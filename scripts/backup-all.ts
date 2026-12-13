// Before a deploy that could touch the Durable Objects (an alchemy or effect upgrade), snapshot every workspace and
// the directory twice: a backup run in R2, which the operator console restores in place, and a local export in
// exports/ (scripts/import.ts loads one back), which survives anything that happens on Cloudflare.
// Usage: bun scripts/backup-all.ts [name...] (default: every workspace and the directory). Reads DOMAIN and
// OPERATOR_TOKEN from .env. Exits non-zero unless every backup completed and every export was written.
import { runTime } from "../src/worker/snapshot.ts";

const api = `https://${process.env.DOMAIN}/api/admin`;
const headers = { Authorization: `Bearer ${process.env.OPERATOR_TOKEN}`, "Content-Type": "application/json" };

async function call<T>(path: string, method = "GET"): Promise<T> {
  const res = await fetch(`${api}${path}`, { method, headers });
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

const { workspaces } = await call<{ workspaces: { slug: string }[] }>("/workspaces");
const only = process.argv.slice(2);
const stores = [...workspaces.map((w) => ({ name: w.slug, path: `/workspaces/${w.slug}` })), { name: "directory", path: "/directory" }].filter(
  (s) => only.length === 0 || only.includes(s.name),
);
if (only.length && stores.length !== only.length) throw new Error(`unknown: ${only.filter((n) => !stores.some((s) => s.name === n)).join(", ")}`);

// Backups are resumable jobs that run one at a time: queue them all, then wait for a complete run that started
// after the queueing. A run the nightly schedule had already started finishes first, and doesn't count.
const failed: string[] = [];
const queued: typeof stores = [];
const startedAt = Date.now();
for (const s of stores) {
  try {
    const r = await call<{ error?: string }>(`${s.path}/backup`, "POST");
    if (r.error) failed.push(`backup ${s.name} (${r.error})`);
    else queued.push(s);
  } catch (e) {
    failed.push(`backup ${s.name} (${(e as Error).message})`);
  }
}
for (const s of queued) {
  const deadline = Date.now() + 10 * 60_000;
  let run: string | undefined;
  while (Date.now() < deadline) {
    const runs = await call<{ runs: string[] }>(`${s.path}/backups`).then((r) => r.runs, () => []);
    run = runs.find((r) => runTime(r) >= startedAt - 1000);
    if (run) break;
    await Bun.sleep(3000);
  }
  if (run) console.log(`backup ${s.name}: ${run}`);
  else failed.push(`backup ${s.name} (no new complete run within 10 minutes)`);
}

for (const s of stores) {
  const proc = Bun.spawn(["bun", "scripts/export.ts", s.name], { stdout: "inherit", stderr: "inherit" });
  if ((await proc.exited) !== 0) failed.push(`export ${s.name}`);
}

if (failed.length) {
  console.error(`FAILED: ${failed.join(", ")}`);
  process.exit(1);
}
console.log(`all ${stores.length} backed up to R2 and exported to exports/`);
