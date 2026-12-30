import { expect, test } from "bun:test";
import { bareCode, buildArtifact, compileFile, recheckDay } from "../src/worker/compile.ts";

const files = new Set<string>(["app.tsx", "chart.tsx"]);

test("prose mentioning import/export is not treated as an import", async () => {
  const src = `import { Poll } from "@a/ui";
const notes = ["Import notes from Evernote", 'export "markdown" files'];
export default function App() { return <div>{notes.join(" ")}<Poll id="p" options={["a", "b"]} /></div>; }`;
  expect((await compileFile("app.tsx", src, files)).errors).toEqual([]);
  const mdx = `# Plan\n\nWe import "Notion" pages and export "PDF" files.\n\n<Checklist id="x" items={["Import data", "Export: \\"all\\""]} />\n`;
  expect((await compileFile("index.mdx", mdx, files)).errors).toEqual([]);
});

test("unused or type-only bad imports are still reported", async () => {
  const r = await compileFile("app.tsx", 'import x from "lodash";\nexport default () => <div />;', files);
  expect(r.errors[0]?.message).toContain('"lodash"');
  const dyn = await compileFile("app.tsx", 'export default () => { import("left-pad"); return null; };', files);
  expect(dyn.errors[0]?.message).toContain('"left-pad"');
});

test("relative imports resolve without extensions and are rewritten", async () => {
  const r = await buildArtifact({
    "app.tsx": 'import Chart from "./chart";\nexport default () => <Chart />;',
    "chart.tsx": 'export default () => <p className="text-primary">x</p>;',
  });
  expect(r.errors).toEqual([]);
  const app = atob(r.build!.imports["@art/app.tsx"].split(",")[1]);
  expect(app).toContain('"@art/chart.tsx"');
  expect(r.build!.css).toContain("text-primary");
});

test("missing relative import and entry rules", async () => {
  expect((await buildArtifact({ "app.tsx": 'import X from "./nope";\nexport default X;' })).errors[0].message).toContain("./nope");
  expect((await buildArtifact({ "x.tsx": "export default 1;" })).errors[0].message).toContain("no entry file");
  expect((await buildArtifact({ "app.tsx": "export default 1;", "index.mdx": "# x" })).errors[0].message).toContain("several entry files");
  expect((await buildArtifact({ "index.mdx": "# x", "data/a.json": "{bad" })).errors[0].path).toBe("data/a.json");
});

test("MDX supports GFM tables and frontmatter is stripped", async () => {
  const r = await compileFile("index.mdx", "---\ntitle: X\n---\n| a | b |\n|---|---|\n| 1 | 2 |\n", new Set());
  expect(r.errors).toEqual([]);
  expect(r.module!.code).toContain("table");
  expect(r.module!.code).not.toContain("title: X");
});

test("unknown kit names are rejected with suggestions", async () => {
  const tsx = await compileFile("app.tsx", 'import { Buton, Card } from "@a/ui";\nimport { useShared } from "@a/hooks";\nexport default () => <Card><Buton /></Card>;', new Set());
  expect(tsx.errors.map((e) => e.message)).toEqual(['"Buton" is not exported by @a/ui. Did you mean Button?']);
  const mdx = await compileFile("index.mdx", "# Hi\n\n<Pol id=\"x\" options={[\"a\"]} />\n\n<Poll id=\"y\" options={[\"a\"]} />\n", new Set());
  expect(mdx.errors.map((e) => e.message)).toEqual(["<Pol> is not a kit component. Did you mean Poll? See artifact_guide for the list."]);
  const local = await compileFile("index.mdx", "export const Hello = () => <b>hi</b>;\n\n<Hello />\n", new Set());
  expect(local.errors).toEqual([]);
  const icons = await compileFile("app.tsx", 'import { Check, NotAnIcon } from "lucide-react";\nexport default () => <Check />;', new Set());
  expect(icons.errors.length).toBe(1);
});

test("mermaid fences become <Diagram> and are syntax-checked at write time", async () => {
  const ok = await compileFile("index.mdx", "# Flow\n\n```mermaid\nflowchart LR\n  A[Write] --> B[Check]\n```\n", files);
  expect(ok.errors).toEqual([]);
  expect(ok.module!.code).toContain("Diagram");
  expect(ok.module!.blocks!.map((b) => b.id)).toEqual(["flow", "flow-1"]);
  const md = await compileFile("index.md", "```mermaid\nsequenceDiagram\n  A->>B: Hi\n```\n", files);
  expect(md.errors).toEqual([]);
  expect(md.module!.code).toContain("Diagram");

  const bad = await compileFile("index.mdx", "# Flow\n\n```mermaid\nflowchart LR\n  A[Write --> B\n```\n", files);
  expect(bad.errors).toHaveLength(1);
  expect(bad.errors[0].message).toStartWith("mermaid diagram (fence on line 3");
  expect(bad.errors[0].line).toBeGreaterThan(3);

  const pie = await compileFile("index.mdx", '```mermaid\npie title Share\n  "A" : 60\n  "B" : 40\n```\n', files);
  expect(pie.errors[0]?.message).toContain('<Chart type="pie">');
});

test("widths wider than a phone come back as warnings, not errors", async () => {
  const { buildArtifact, phoneWidthWarnings } = await import("../src/worker/compile.ts");
  const r = await buildArtifact({
    "index.mdx": `# Wide\n\n<div className="w-[800px] md:w-[900px] w-full min-w-120 max-w-[2000px]">x</div>\n`,
    "chart.tsx": `export default function C() { return <div style={{ width: 640, maxWidth: "100%" }} />; }`,
  });
  expect(r.errors).toEqual([]);
  expect(r.warnings?.some((w) => w.startsWith("w-[800px] is 800 px"))).toBe(true);
  expect(r.warnings?.some((w) => w.startsWith("min-w-120 is 480 px"))).toBe(true);
  expect(r.warnings?.some((w) => w.includes("md:w-[900px]"))).toBe(false);
  expect(r.warnings?.some((w) => w.startsWith("max-w"))).toBe(false);
  expect(r.warnings?.some((w) => w.startsWith("chart.tsx: width: 640"))).toBe(true);
  expect(phoneWidthWarnings(["w-80", "w-full", "sm:min-w-[50rem]"], {})).toEqual([]);
});

test("data warnings: wrong-case-free missing columns, Notion placeholders, markdown in values, unused files", async () => {
  const { dataWarnings } = await import("../src/worker/compile.ts");
  const code = { "index.mdx": `<Table data="boards.json" columns="Name Layers Price" />` };
  const data = {
    "data/boards.json": [{ name: "A", layers: 2, inStock: "__NO__", note: "**bold**" }],
    "data/unused.json": [{ x: 1 }],
  };
  const w = dataWarnings(code, data as never);
  expect(w.some((x) => x.includes("__YES__"))).toBe(true);
  expect(w.some((x) => x.includes("**markdown**"))).toBe(true);
  expect(w.some((x) => x.startsWith("data/unused.json isn't used"))).toBe(true);
  // "Name" and "Layers" match in another case; only Price is really missing.
  expect(w.find((x) => x.startsWith('Table data="boards.json"'))).toContain("(Price)");
});

test("data warnings: a file whose name is computed isn't called unused; one named outright elsewhere doesn't hide it", async () => {
  const { dataWarnings } = await import("../src/worker/compile.ts");
  const unused = (code: string) => dataWarnings({ "app.tsx": code }, { "data/clips-1.json": { a: "AAAA" } }).filter((w) => w.includes("isn't used"));
  for (const code of [
    "useData(name)",
    "useData<Clip[]>(name)",
    "useData<Record<string, string>>(`clips-${n}.json`)",
    'useData<Clip>("clips-" + n + ".json")',
    "<Table data={`clips-${n}.json`} />",
    "const file = `clips-${n}.json`; <Table data={file} />",
    '<Table data={"clips-" + n + ".json"} />',
  ]) expect(unused(code)).toEqual([]);
  for (const code of ['useData("other.json")', "useData<Record<string, string>>('other.json')", "<Table data={rows} />", "// call useData() here"]) expect(unused(code)).toHaveLength(1);
});

test("data warnings: a Notes box whose placeholder lists fields is a log, so a Ledger is suggested", async () => {
  const { dataWarnings } = await import("../src/worker/compile.ts");
  const warn = (placeholder: string) => dataWarnings({ "index.mdx": `<Notes id="log" placeholder="${placeholder}" />` }, {});
  expect(warn("Date; recipe/version; base VG/PG; actual amounts; rest time")[0]).toContain("Ledger");
  expect(warn("Date / Project / Worked on / What improved")[0]).toContain("Ledger");
  // An ordinary prompt isn't a form.
  expect(warn("Anything we should remember about this?")).toEqual([]);
  expect(warn("Ideas, questions, links")).toEqual([]);
});

test("sources: a citation must name a source in its file, and the file must be well formed", async () => {
  const { buildArtifact } = await import("../src/worker/compile.ts");
  const page = (body: string) => ({ "index.mdx": `# T\n\n${body}\n` });
  const sources = JSON.stringify([{ id: "ftc", title: "FTC rule", url: "https://ftc.gov", checked: "2026-10-25", kind: "official" }]);
  const ok = await buildArtifact({ ...page(`Fees are capped.<Cite id="ftc" />\n\n<Sources />`), "data/sources.json": sources });
  expect(ok.errors).toEqual([]);
  // The default file counts as used.
  expect(ok.warnings ?? []).toEqual([]);
  const missing = await buildArtifact({ ...page(`Capped.<Cite id="nope" />\n\n<Sources />`), "data/sources.json": sources });
  expect(missing.errors.map((e) => e.message).join()).toContain('<Cite id="nope"> names no source');
  const bad = await buildArtifact({ ...page(`<Sources />`), "data/sources.json": JSON.stringify([{ id: "a b", url: "ftp://x", checked: "2026-02-30" }]) });
  expect(bad.errors.length).toBeGreaterThanOrEqual(3);
  const noFile = await buildArtifact(page(`<Sources />`));
  expect(noFile.errors[0]?.message).toContain("doesn't exist");
  const unlisted = await buildArtifact({ ...page(`Capped.<Cite id="ftc" />`), "data/sources.json": sources });
  expect(unlisted.errors).toEqual([]);
  expect(unlisted.warnings?.some((w) => w.includes("no <Sources"))).toBe(true);
});

test("a check dated in the future is refused, with a day's slack for writers on UTC", async () => {
  const { buildArtifact } = await import("../src/worker/compile.ts");
  const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const asOf = (checked: string) => buildArtifact({ "index.mdx": `# T\n\n<AsOf checked="${checked}" />\n` });
  expect((await asOf(iso(1))).errors).toEqual([]);
  expect((await asOf(iso(3))).errors[0]?.message).toContain("is in the future");
  expect((await asOf("soon")).errors[0]?.message).toContain("ISO date");
  const sources = (checked: string) =>
    buildArtifact({ "index.mdx": `# T\n\n<Sources />\n`, "data/sources.json": JSON.stringify([{ id: "a", title: "A", checked }]) });
  expect((await sources(iso(0))).errors).toEqual([]);
  expect((await sources(iso(3))).errors[0]?.message).toContain('"checked" is in the future');
});

test("a Decision's deciders must be literal emails, so the server can hold the page to them", async () => {
  const { buildArtifact } = await import("../src/worker/compile.ts");
  const page = (tag: string) => ({ "index.mdx": `# T\n\n${tag}\n` });
  expect((await buildArtifact(page(`<Decision id="go" question="Ship?" options={["Yes", "No"]} deciders={["sam@example.com", 'dana@example.com']} />`))).errors).toEqual([]);
  expect((await buildArtifact(page(`<Decision id="go" question="Ship?" options={["Yes", "No"]} />`))).errors).toEqual([]);
  const computed = await buildArtifact(page(`export const LIST = ["sam@example.com"]\n\n<Decision id="go" question="Ship?" options={["Yes", "No"]} deciders={LIST} />`));
  expect(computed.errors[0]?.message).toContain("literally");
});

test("recipe and evidence checks only look at the kit's own components, read whole tags, and skip computed props", async () => {
  const { buildArtifact } = await import("../src/worker/compile.ts");
  // A page with its own Sources/Cite component isn't held to the kit's data file.
  const own = await buildArtifact({ "app.tsx": `function Sources({ items }: { items: string[] }) { return <ul>{items.map((i) => <li key={i}>{i}</li>)}</ul>; }\nexport default function App() { return <Sources items={["a"]} />; }\n` });
  expect(own.errors).toEqual([]);
  // A ">" inside an earlier prop doesn't end the tag: data="x.json" is still seen.
  const arrow = await buildArtifact({
    "app.tsx": `import { Shortlist } from "@a/ui";\nexport default function App() { return <Shortlist key={[1].map((n) => n > 0).join()} data="x.json" />; }\n`,
    "data/x.json": JSON.stringify({ question: "Which?", checked: "2026-10-20", options: [
      { id: "a", name: "A", verdict: "close", summary: "First.", url: "https://a.example" },
      { id: "b", name: "B", verdict: "conditional", summary: "Second.", url: "https://b.example" },
    ] }),
  });
  expect(arrow.errors).toEqual([]);
  // A spread may carry data: not checked here.
  const spread = await buildArtifact({ "app.tsx": `import { Findings } from "@a/ui";\nconst p = { data: "f.json" };\nexport default function App() { return <Findings {...p} />; }\n` });
  expect(spread.errors.filter((e) => e.message.includes("findings.json"))).toEqual([]);
  // data-id isn't id.
  const sources = JSON.stringify([{ id: "a", title: "A", url: "https://a.example" }]);
  const hyphen = await buildArtifact({ "index.mdx": `# T\n\nX.<Cite data-note="zz" id="a" />\n\n<Sources />\n`, "data/sources.json": sources });
  expect(hyphen.errors).toEqual([]);
  // A tag mentioned in a TSX comment isn't a use.
  const comment = await buildArtifact({ "app.tsx": `// <Shortlist />\nexport default function App() { return <p>hi</p>; }\n` });
  expect(comment.errors).toEqual([]);
  // A recorded answer is written out whole, or the page would quietly show the question as open.
  const rec = (decided: string) => buildArtifact({ "index.mdx": `# T\n\n<Decision id="go" question="Ship?" options={["Yes", "No"]} decided={${decided}} />\n` });
  expect((await rec(`{ choice: "Yes", by: "sam@example.com", on: "2026-12-18", note: "In chat" }`)).errors).toEqual([]);
  expect((await rec(`{ choice: "Yes", by: "sam@example.com" }`)).errors[0]?.message).toContain("<Decision decided>");
  expect((await rec(`{ choice: "Yes", by: "sam@example.com", on: "18 Dec" }`)).errors[0]?.message).toContain("YYYY-MM-DD");
  expect((await rec(`ANSWER`)).errors[0]?.message).toContain("<Decision decided>");
  expect((await rec(`{ choice: "Don't ship", by: "Sam O'Neil", on: '2026-12-18' }`)).errors).toEqual([]);
  expect((await rec(`{ choice: "Yes", by: "sam@example.com", on: "2026-13-45" }`)).errors[0]?.message).toContain("YYYY-MM-DD");
  // deciders with no email can't be held to anyone.
  const noEmail = await buildArtifact({ "index.mdx": `# T\n\n<Decision id="go" question="Ship?" options={["Yes", "No"]} deciders={["Sam"]} />\n` });
  expect(noEmail.errors[0]?.message).toContain("literally");
});

test("an undeclared JSX component in TSX is refused; declared forms are not", async () => {
  const bad = await compileFile("app.tsx", `import { Poll } from "@a/ui";\nexport default () => <div><Poll id="p" options={["a"]} /><Accordion>x</Accordion></div>;`, files);
  expect(bad.errors.map((e) => e.message)).toEqual([expect.stringContaining('<Accordion> is used but Accordion is never imported: add it to import { … } from "@a/ui"')]);
  const member = await compileFile("app.tsx", `export default () => <Foo.Bar />;`, files);
  expect(member.errors[0]?.message).toContain("<Foo> is used but Foo is never imported");
  const fragment = await compileFile("app.tsx", `export default () => <React.Fragment />;`, files);
  expect(fragment.errors[0]?.message).toContain("write <>…</> for a fragment");
  // A browser global is no component either.
  expect((await compileFile("app.tsx", `export default () => <Map />;`, files)).errors[0]?.message).toContain("<Map> is used but");
  const okSources = [
    `import { Accordion } from "@a/ui";\nexport default () => <Accordion />;`,
    `import { Accordion as Acc } from "@a/ui";\nexport default () => <Acc />;`,
    `import * as UI from "@a/ui";\nexport default () => <UI.Accordion />;`,
    `import Chart from "./chart";\nexport default () => <Chart />;`,
    `export default function App({ Icon }: { Icon: React.ComponentType }) { return <Icon />; }`,
    `export default ({ icon: Icon }: any) => <Icon />;`,
    `import { A, B } from "lucide-react";\nconst cond = true;\nexport default () => { const Icon = cond ? A : B; return <Icon />; };`,
    `export default () => <Row />;\nfunction Row() { return <p />; }`,
    `export default () => <Row />;\nconst Row = () => <p />;`,
    `export default () => <>{[1].map(() => <Item key="a" />)}</>;\nclass Item extends Object {}`,
    `// <Ghost /> in a comment\nexport default () => <p>{"<Ghost>"} and &lt;Ghost&gt;</p>;`,
  ];
  for (const src of okSources) {
    const r = await compileFile("app.tsx", src, files);
    expect(r.errors.filter((e) => e.message.includes("never imported"))).toEqual([]);
  }
});

test("save warnings for dated headings, hand-written freshness and wide tables", async () => {
  const { dataWarnings } = await import("../src/worker/compile.ts");
  const log = dataWarnings({ "index.mdx": "## 24 October checkpoint\n\nx\n\n## 2026-10-25\n\n## Oct 29 update\n\n## 30 Oct\n" }, {});
  expect(log.some((w) => w.includes("use <Log> over data/log.json"))).toBe(true);
  // Three, or mixed levels (an itinerary's days under a trip), aren't a log.
  expect(dataWarnings({ "index.mdx": "## 12 March: Rome\n## 13 March: Florence\n## 14 March: Siena\n" }, {})).toEqual([]);
  expect(dataWarnings({ "index.mdx": "## 24 October checkpoint\n### 2026-10-25\n## 1 Nov\n### 2 Nov\n" }, {})).toEqual([]);
  expect(dataWarnings({ "index.mdx": "<Log />\n## 1 May\n## 2 May\n## 3 May\n" }, {}).some((w) => w.includes("<Log>"))).toBe(false);
  expect(dataWarnings({ "index.mdx": "```\n## 1 May\n## 2 May\n## 3 May\n```\n" }, {})).toEqual([]);

  const fresh = (s: string) => dataWarnings({ "index.mdx": s }, {}).filter((w) => w.includes("<AsOf"));
  expect(fresh("Last checked 24 October 2026.")).toHaveLength(1);
  expect(fresh("As of 3 March the rule applies.")).toEqual([]);
  expect(fresh("Checked on 2026-10-29")).toHaveLength(1);
  expect(fresh('<AsOf checked="2026-10-29" />\nLast checked 24 October')).toEqual([]);
  expect(fresh("As of now we agree. `as of May 5`")).toEqual([]);

  expect(fresh("**Checked:** 2026-12-22. Next check Friday.")).toHaveLength(1);
  expect(fresh("- checked 3 May: fine\n\nWe checked 12 May bookings.")).toEqual([]);
  // Plain Markdown is told to become a page that can hold one.
  const plain = dataWarnings({ "index.md": "# Watch\n\nChecked 2026-12-22. Next check 2026-12-29." }, {});
  expect(plain.some((w) => w.includes("index.md can't hold"))).toBe(true);
  expect(dataWarnings({ "index.md": "# Notes\n\nNothing dated." }, {})).toEqual([]);

  const ticked = (s: string) => dataWarnings({ "index.mdx": s }, {}).filter((w) => w.includes("tick it with artifact_state"));
  expect(ticked('<Checklist id="a" items={["Done: book the room", "Pay"]} />')).toHaveLength(1);
  for (const s of ['items={["Get the form done: page 2"]}', 'title="Done: before launch" items={["x"]}', 'items={["Done-for-you setup"]}']) expect(ticked(`<Checklist id="a" ${s} />`)).toEqual([]);
  const asks = (s: string) => dataWarnings({ "index.mdx": s }, {}).filter((w) => w.includes("asks for an answer in prose"));
  expect(asks("Try both, then tell me which one fits.")).toHaveLength(1);
  expect(asks('Tell me which one fits.\n\n<Decision id="fit" question="Which?" options={["A", "B"]} />')).toEqual([]);
  expect(asks("```\nTell me which one fits.\n```\n\nThey tell me it works.")).toEqual([]);
  expect(asks('She let me know one day later.\n\n> Ask: "tell me which files changed"\n\nHe would tell me which to cook.')).toEqual([]);
  expect(asks('Let me know which you like.\n\n<Comments id="c" />')).toEqual([]);

  const says = (s: string, part: string) => dataWarnings({ "index.mdx": s }, {}).some((w) => w.includes(part));
  expect(says('<Callout type="warning">Careful</Callout>', "takes tone")).toBe(true);
  expect(says('<Callout tone="warning">Careful</Callout>', "takes tone")).toBe(false);
  expect(says('<Decision id="a" question="Ship?" options={["Yes", "No"]} description="Decided 3 May in chat: yes" />', "still shows as open")).toBe(true);
  expect(says('<Decision id="a" question="Ship?" options={["Yes", "No"]} description="Done 3 May" />', "still shows as open")).toBe(true);
  expect(says('<Decision id="a" question="Ship?" options={["Yes", "No"]} description="Done, or keep going?" />', "still shows as open")).toBe(false);
  expect(says('<Decision id="a" question="Ship?" options={["Yes", "No"]} description="Done on the server this is dearer" />', "still shows as open")).toBe(false);
  expect(says('<Decision id="a" question="Ship?" options={["Yes", "No"]} description="Deciding this unblocks the build" />', "still shows as open")).toBe(false);

  const rows = Array.from({ length: 40 }, (_, i) => ({ a: i, b: "x", c: "y", d: "z" }));
  const wide = (tag: string) => dataWarnings({ "index.mdx": tag }, { "data/r.json": rows as never }).filter((w) => w.includes("cards"));
  expect(wide('<Table data="r.json" />')[0]).toContain("40 cards");
  expect(wide('<Table data="r.json" limit={10} />')).toEqual([]);
  expect(wide('<Table data="r.json" onRowClick={(r) => go(r)} limit={10} />')).toEqual([]);
  expect(wide('<Table data="r.json" cards="never" />')).toEqual([]);
  expect(wide('<Table data="r.json" columns="a b" />')).toEqual([]);
  const few = Array.from({ length: 10 }, (_, i) => ({ a: i, b: "x", c: "y", d: "z" }));
  expect(dataWarnings({ "index.mdx": '<Table data="r.json" />' }, { "data/r.json": few as never }).some((w) => w.includes("cards"))).toBe(false);
});

const SCENE_HEAD = 'import * as THREE from "three";\nimport { Scene } from "@a/ui";';
const SCENE_OK = 'return <Scene title="Rack" description="Two racks, side by side." build={({ scene, solid }) => { scene.add(solid(new THREE.BoxGeometry(1, 1, 1))); }} />;';
const sceneApp = (body = SCENE_OK, head = SCENE_HEAD) => ({ "app.tsx": `${head}\nexport default function App() {\n${body}\n}` });
const messages = async (files: Record<string, string>) => (await buildArtifact(files)).errors.map((e) => e.message);

test("three.js saves inside a <Scene>, and only there", async () => {
  expect(await messages(sceneApp())).toEqual([]);
  // In MDX, the scene lives in its own module.
  expect(await messages({ "index.mdx": 'import Rack from "./rack";\n\n# Rack\n\n<Rack />\n', "rack.tsx": sceneApp()["app.tsx"] })).toEqual([]);
  const loose = await messages({ "app.tsx": 'import * as THREE from "three";\nexport default () => <p>{THREE.REVISION}</p>;' });
  expect(loose).toHaveLength(1);
  expect(loose[0]).toContain("no <Scene> draws with it");
  // Only the package root: the kit already has what the addons are usually imported for.
  const addon = await messages(sceneApp(SCENE_OK, `${SCENE_HEAD}\nimport { OrbitControls } from "three/addons/controls/OrbitControls.js";`));
  expect(addon.some((m) => m.includes('only "three" itself is'))).toBe(true);
  expect(addon.some((m) => m.includes("don't add controls"))).toBe(true);
});

test("scene code that brings its own renderer, camera, loop or loader is refused, with what to do instead", async () => {
  const own = (line: string) => messages(sceneApp(`${line}\n${SCENE_OK}`));
  expect((await own("const r = new THREE.WebGLRenderer();"))[0]).toContain("owns the renderer");
  expect((await own("const c = new THREE.PerspectiveCamera(50, 1, 0.1, 100);"))[0]).toContain("frames its own camera");
  expect((await own("requestAnimationFrame(() => {});"))[0]).toContain("no frame loop");
  expect((await own("new THREE.TextureLoader().load('x.png');"))[0]).toContain("no network");
  // A comment or a fenced example names these without using them, and a page without three.js may loop as it likes.
  expect(await own("// no WebGLRenderer or requestAnimationFrame here")).toEqual([]);
  expect(await messages({ "index.mdx": '# Notes\n\n```js\nimport * as THREE from "three";\nnew THREE.WebGLRenderer();\n```\n' })).toEqual([]);
  expect(await messages({ "app.tsx": "export default function App() { requestAnimationFrame(() => {}); return <p>x</p>; }" })).toEqual([]);
});

test("a Scene has a title and a description, and three's own Scene isn't imported over the kit's", async () => {
  const untitled = await messages(sceneApp('return <Scene description="Two racks." build={({ scene }) => { scene.add(new THREE.Group()); }} />;'));
  expect(untitled).toHaveLength(1);
  expect(untitled[0]).toContain("needs a title (");
  const blank = await messages(sceneApp('return <Scene title="" build={({ scene }) => { scene.add(new THREE.Group()); }} />;'));
  expect(blank[0]).toContain("needs a title and a description");
  // Worked out in code (a desk's width in the description) or passed on in a spread: the component checks those itself.
  expect(await messages(sceneApp('const t = "Rack";\nreturn <Scene title={t} description={`${t}, 12U`} build={({ scene }) => { scene.add(new THREE.Group()); }} />;'))).toEqual([]);
  expect(await messages(sceneApp('const props = { title: "Rack", description: "12U" };\nreturn <Scene {...props} build={({ scene }) => { scene.add(new THREE.Group()); }} />;'))).toEqual([]);
  const clash = await messages({ "app.tsx": 'import { Scene, Group } from "three";\nimport * as ui from "@a/ui";\nexport default () => <ui.Card>{String(Scene)}{String(Group)}</ui.Card>;' });
  expect(clash.some((m) => m.includes(`don't import Scene from "three"`))).toBe(true);
});

test("what a page only says about three.js sets nothing off: prose, strings, comments, its own names", async () => {
  // A TSX page that talks about the things a Scene owns, and has a class of its own called a loader.
  const talk = `const note = "we don't use requestAnimationFrame or a WebGLRenderer";
  const more = \`no PerspectiveCamera, no TextureLoader, built with THREE.js\`;
  // THREE.Geometry is gone; THREE.js scene for the rack
  /* new THREE.WebGLRenderer() would be refused */
  class DataLoader { load() { return 1; } }
  const first = /["'\/]WebGLRenderer/.test(note) ? new DataLoader().load() : 0;
  return <div><p>Image notes: ImageLoader, OrbitControls, WebGLRenderer {first}</p><Scene title="WebGLRenderer notes" description={more} build={({ scene }) => { scene.add(new THREE.Group()); }} /></div>;`;
  expect(await messages(sceneApp(talk))).toEqual([]);
  // The same in MDX, where prose is most of the page.
  const mdx = 'import * as THREE from "three";\n\n# Notes\n\nWe don\'t create a WebGLRenderer here (a "PerspectiveCamera" neither), and THREE.js draws it.\n\n<Scene title="Box" description="A box." build={({ scene }) => { scene.add(new THREE.Group()); }} />\n';
  expect(await messages({ "index.mdx": mdx })).toEqual([]);
  // A type is not a use.
  expect(await messages(sceneApp(SCENE_OK, `${SCENE_HEAD}\nimport type { WebGLRenderer } from "three";\nconst keep = (r?: THREE.WebGLRenderer | WebGLRenderer) => r;`))).toEqual([]);
});

test("real uses are still caught beside text that mentions them", async () => {
  // An apostrophe in one template and one in another used to pair up and hide the code between them.
  const hidden = await messages(sceneApp("const a = `it's`; const b = THREE.Geometry; const c = `it's`;\n" + SCENE_OK));
  expect(hidden).toEqual(["THREE.Geometry doesn't exist in three.js r188."]);
  const inTemplate = await messages(sceneApp("const s = `${new THREE.WebGLRenderer()} and ${THREE.Geometri}`;\n" + SCENE_OK));
  expect(inTemplate.some((m) => m.includes("THREE.Geometri doesn't exist"))).toBe(true);
  expect(inTemplate.some((m) => m.includes("owns the renderer"))).toBe(true);
  // Names taken out of the namespace are held to it too.
  const taken = await messages(sceneApp("const { Mesh, Geometry, BoxGeometry: Box } = THREE;\n" + SCENE_OK));
  expect(taken).toEqual(["THREE.Geometry doesn't exist in three.js r188."]);
  // three's own loader is named; three has no default export.
  expect((await messages(sceneApp("new THREE.ObjectLoader();\n" + SCENE_OK)))[0]).toStartWith("ObjectLoader fetches files");
  const whole = await messages(sceneApp(SCENE_OK.replace(/THREE/g, "T3"), 'import T3 from "three";\nimport { Scene } from "@a/ui";'));
  expect(whole).toEqual(['three has no default export, so T3 would be undefined: write import * as T3 from "three"']);
});

test("a Scene's own mistakes name their file: a view that doesn't exist, three's Scene imported over the kit's", async () => {
  const r = await buildArtifact({ "index.mdx": 'import Box from "./box";\n\n<Box />\n', "box.tsx": sceneApp('return <Scene title="A" description="B" view="iso" build={({ scene }) => { scene.add(new THREE.Group()); }} />;')["app.tsx"] });
  expect(r.errors).toEqual([{ path: "box.tsx", message: '<Scene view="iso">: view is one of "angle", "front", "side", "top"' }]);
  const untitled = await buildArtifact({ "index.mdx": 'import Box from "./box";\n\n<Box />\n', "box.tsx": sceneApp('return <Scene title="A" build={({ scene }) => { scene.add(new THREE.Group()); }} />;')["app.tsx"] });
  expect(untitled.errors.map((e) => e.path)).toEqual(["box.tsx"]);
  // One error, about the import: not also "no <Scene> draws with it".
  const clash = await messages({ "app.tsx": 'import { Scene, Group } from "three";\nexport default () => <Scene title="A" description="B" build={({ scene }) => { scene.add(new Group()); }} />;' });
  expect(clash).toEqual([`don't import Scene from "three": build() is given the scene, and <Scene> is the kit's. Write import * as THREE from "three"`]);
});

test("bareCode keeps what runs and drops what is only said", () => {
  const cases: [string, string][] = [
    ['const a = "THREE.Geometry"; // THREE.Geometry\nconst b = THREE.Mesh;', 'const a = ""; \nconst b = THREE.Mesh;'],
    ["const s = `a ${THREE.Foo + `x ${y}`} b`;", "const s = `${THREE.Foo + `${y}`}`;"],
    ['const g = "/*"; f(); /* x */ g()', 'const g = ""; f();   g()'],
    ['const u = "a // b"; f()', 'const u = ""; f()'],
    ["const r = /[\"'/]x/g.test(s) ? a / b : c / d; t('x')", 'const r = / /g.test(s) ? a / b : c / d; t("")'],
    ["x = a / 2; y = b / c; // d", "x = a / 2; y = b / c; "],
    ["const o = `${{ a: `}` }.a}` + X", "const o = `${{ a: `` }.a}` + X"],
    ["const q = 'unterminated\nconst z = 1", 'const q = ""const z = 1'],
  ];
  for (const [input, want] of cases) expect(bareCode(input)).toBe(want);
});

test("THREE.<name> is held to the pinned three.js revision, with the nearest real name", async () => {
  const gone = await messages(sceneApp('return <Scene title="A" description="B" build={({ scene }) => { scene.add(new THREE.Mesh(new THREE.Geometry(), new THREE.MeshLamberMaterial())); }} />;'));
  expect(gone).toHaveLength(2);
  expect(gone[0]).toMatch(/^THREE\.Geometry doesn't exist in three\.js r\d+\./);
  expect(gone[1]).toContain("THREE.MeshLamberMaterial doesn't exist");
  expect(gone[1]).toContain("Did you mean MeshLambertMaterial?");
  // Named imports go through the same list; text in a string names nothing.
  expect((await messages(sceneApp(SCENE_OK, 'import { BoxGeometri } from "three";\nimport * as THREE from "three";\nimport { Scene } from "@a/ui";')))[0]).toContain('"BoxGeometri" is not exported by three. Did you mean BoxGeometry?');
  expect(await messages(sceneApp('return <Scene title="A" description="Made with THREE.js" build={({ scene, label }) => { scene.add(new THREE.Group()); label("THREE.js", [0, 0, 0]); }} />;'))).toEqual([]);
});

test("the recheck day is the earliest literal next, from stamps and shortlists", () => {
  expect(recheckDay({ "index.mdx": "# T" })).toBeNull();
  expect(recheckDay({ "index.mdx": '<AsOf checked="2026-10-01" next="2026-12-01" />\n<AsOf checked="2026-10-01" next="soon" />' })).toBe("2026-12-01");
  const page = { "index.mdx": '<Shortlist />\n\n<AsOf checked="2026-10-01" next="2026-12-01" />' };
  expect(recheckDay({ ...page, "data/shortlist.json": '{"next":"2026-11-02"}' })).toBe("2026-11-02");
  expect(recheckDay({ ...page, "data/shortlist.json": "null" })).toBe("2026-12-01");
  // An example in a code block isn't a stamp.
  expect(recheckDay({ "index.mdx": '```mdx\n<AsOf checked="2026-10-01" next="2026-12-01" />\n```' })).toBeNull();
});

test("AsOf needs a date or a live file", async () => {
  const errors = async (tag: string) => (await buildArtifact({ "index.mdx": `# T\n\n${tag}\n` })).errors.map((e) => e.message).join();
  expect(await errors("<AsOf />")).toContain("<AsOf> needs checked=");
  expect(await errors('<AsOf data="prices.json" scope="prices" />')).toBe("");
  expect(await errors("<AsOf checked={x.day} />".replace("x.day", '["2026-10-01"][0]'))).toBe("");
});
