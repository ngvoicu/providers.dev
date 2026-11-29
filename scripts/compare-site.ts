// node scripts/compare-site.ts: the site before the switch and after it, address by address (docs/design/static-at-deploy.md,
// section 6). Run by hand; not part of `npm run check`.
//
// Before is the code of a commit (by default where this branch leaves upstream/main), checked out in a worktree of its
// own; after is this checkout. Both are built from the same data with one fixed instant for `generated_at`, both are
// started with `wrangler dev` on free local ports (never 8787 or 8317), and every address of section 6's table is
// asked of both, one family after another. Status, headers and body are compared; a difference the table of allowed
// differences does not cover is a fault. The report says how many by family and by row, and lists every fault.
//
//   --before <commit>      the code before (default: git merge-base HEAD upstream/main)
//   --work <dir>           where the worktree of before and the report go (default: <tmp>/providers-dev-compare)
//   --at <instant>         generated_at of both builds (default: now)
//   --families a,b         only these families (pages, twins, api-object, api-lists, programs, exports, crawlers,
//                          redirects, products)
//   --skip-build           use the builds already in place (the same --at must have made them)
//   --concurrency <n>      requests in flight to each site (default 6)
//
// Exit status 1 when anything differs outside the table.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest, Agent } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { ROOT } from "./lib/files.ts";
import { addresses, compare, FAMILIES, NOTES, ROWS, seoOf, SITE_HOST, type Answer, type Ask, type Difference, type Family, type Note, type Row } from "./lib/compare-site.ts";
import type { Index } from "../src/core/entries.ts";
import type { Meta } from "../src/core/schema.ts";

const { values: args } = parseArgs({
  options: {
    before: { type: "string" }, work: { type: "string" }, at: { type: "string" }, families: { type: "string" },
    "skip-build": { type: "boolean", default: false }, concurrency: { type: "string", default: "6" },
  },
});
const FORBIDDEN_PORTS = new Set([8787, 8317]);
const started = performance.now();
const seconds = (since: number): number => Math.round((performance.now() - since) / 100) / 10;
const git = (...argv: string[]): string => execFileSync("git", argv, { cwd: ROOT, encoding: "utf8" }).trim();
const run = (cwd: string, command: string, argv: string[], env: Record<string, string> = {}): void => {
  execFileSync(command, argv, { cwd, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, ...env } });
};

const work = args.work ?? join(tmpdir(), "providers-dev-compare");
const beforeCommit = git("rev-parse", args.before ?? git("merge-base", "HEAD", "upstream/main"));
const afterCommit = git("rev-parse", "HEAD");
const at = new Date(args.at ?? new Date().toISOString()).toISOString();
const families = (args.families?.split(",") ?? [...FAMILIES]) as Family[];
for (const family of families) if (!FAMILIES.includes(family)) throw new Error(`Unknown family ${family}.`);
const concurrency = Math.max(1, Number(args.concurrency));
mkdirSync(work, { recursive: true });

// ---- the two checkouts
const trees = { before: join(work, "before"), after: ROOT };
if (!existsSync(trees.before)) git("worktree", "add", "--detach", trees.before, beforeCommit);
else execFileSync("git", ["checkout", "--detach", "--quiet", beforeCommit], { cwd: trees.before });
if (!existsSync(join(trees.before, "node_modules"))) {
  // The same lockfile: the same packages. Otherwise its own install.
  if (readFileSync(join(trees.before, "package-lock.json"), "utf8") === readFileSync(join(ROOT, "package-lock.json"), "utf8")) symlinkSync(join(ROOT, "node_modules"), join(trees.before, "node_modules"));
  else run(trees.before, "npm", ["ci", "--no-audit", "--no-fund"]);
}

// ---- the builds: one dataset, one instant
const timings: Record<string, number> = {};
const publishAt = `import { publish } from "./scripts/lib/publish.ts"; import { DATA, ROOT } from "./scripts/lib/files.ts";
const report = publish({ dataDir: DATA, rootDir: ROOT, now: () => new Date(process.env.COMPARE_AT) });
if (!report.ok) { console.error(report.errors.join("\\n")); process.exit(1); }`;
// The Worker's bundle (since the API answers from it), where the checkout has one.
const bundleAt = `import { join } from "node:path"; import { placeBundle } from "./scripts/lib/bundle-files.ts"; import { DATA, ROOT } from "./scripts/lib/files.ts";
placeBundle(join(DATA, "published"), join(ROOT, "worker", "generated"));`;
const pagesAt = `import { join } from "node:path"; import { buildPages } from "./scripts/lib/build-pages.ts"; import { DATA, ROOT } from "./scripts/lib/files.ts";
const report = await buildPages({ published: join(DATA, "published"), dist: join(ROOT, "dist"), now: () => new Date(process.env.COMPARE_AT) });
console.log(\`Pages: \${report.pages} pages, \${report.twins} twins in \${report.seconds.toFixed(1)} s\`);`;
/** One checkout built as its own `npm run build` builds it, at the one instant: staged (before the pages were files), or with its pages and, where it has one, its bundle. */
function build(tree: string, env: Record<string, string>): void {
  run(tree, "node", ["--input-type=module", "-e", publishAt], env);
  if (existsSync(join(tree, "scripts", "lib", "bundle-files.ts"))) run(tree, "node", ["--input-type=module", "-e", bundleAt], env);
  if (!existsSync(join(tree, "scripts", "build-pages.ts"))) run(tree, "npm", ["run", "--silent", "stage"]);
  run(tree, "npm", ["run", "--silent", "build:site"]);
  if (existsSync(join(tree, "scripts", "build-pages.ts"))) run(tree, "node", ["--input-type=module", "-e", pagesAt], env);
}
if (!args["skip-build"]) {
  const env = { COMPARE_AT: at };
  let since = performance.now();
  build(trees.before, env);
  timings["build before"] = seconds(since);
  since = performance.now();
  build(trees.after, env);
  run(trees.after, "node", ["scripts/count-files.ts"]);
  timings["build after"] = seconds(since);
}
const metaOf = (tree: string): Meta => JSON.parse(readFileSync(join(tree, "data", "published", "site", "data", "meta.json"), "utf8")) as Meta;
const metas = { before: metaOf(trees.before), after: metaOf(trees.after) };
// One instant. The version may differ only where the data does: the report says how (row "version").
if (metas.before.generated_at !== metas.after.generated_at) {
  throw new Error(`The two builds are not of one dataset: ${metas.before.dataset_version} at ${metas.before.generated_at}, ${metas.after.dataset_version} at ${metas.after.generated_at}.`);
}

// ---- the two sites, with Wrangler
async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { const address = server.address(); server.close(() => resolve(typeof address === "object" && address ? address.port : 0)); });
    });
    if (port > 0 && !FORBIDDEN_PORTS.has(port)) return port;
  }
}
/** The Worker's configuration without its routes: the request's Host header is then the hostname the Worker sees, as at the edge. */
const LOCAL_CONFIG = ".compare-wrangler.jsonc";
const servers: ChildProcess[] = [];
async function startSite(tree: string): Promise<number> {
  const config = readFileSync(join(tree, "wrangler.jsonc"), "utf8").replace(/"routes": \[[\s\S]*?\],/, "");
  writeFileSync(join(tree, LOCAL_CONFIG), config);
  const port = await freePort();
  const child = spawn("npx", ["wrangler", "dev", "-c", LOCAL_CONFIG, "--port", String(port), "--ip", "127.0.0.1", "--inspector-port", String(await freePort()), "--log-level", "warn"], {
    cwd: tree, detached: true, stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, CHOKIDAR_USEPOLLING: "1", CHOKIDAR_INTERVAL: "2000", WRANGLER_SEND_METRICS: "false" },
  });
  servers.push(child);
  for (let tries = 0; tries < 180; tries += 1) {
    try {
      const answer = await ask(port, { family: "crawlers", path: "/robots.txt" });
      if (answer.status === 200) return port;
    } catch { /* not yet */ }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`wrangler dev in ${tree} did not start.`);
}
function stopSites(): void {
  for (const child of servers) if (child.pid) try { process.kill(-child.pid, "SIGTERM"); } catch { /* gone */ }
  for (const tree of Object.values(trees)) rmSync(join(tree, LOCAL_CONFIG), { force: true });
}
process.on("exit", stopSites);
process.on("SIGINT", () => process.exit(130));

const agent = new Agent({ keepAlive: true, maxSockets: concurrency * 2 });
/** One request to a local site, as the edge would pass it on: the host, X-Forwarded-Proto, the body never decoded. */
function ask(port: number, item: Ask, extra: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1", port, path: item.path, method: item.method ?? "GET", agent,
      headers: { host: item.host ?? SITE_HOST, "x-forwarded-proto": item.proto ?? "https", "user-agent": "compare-site", ...item.headers, ...extra },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(", ") : value;
        resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks) });
      });
      res.on("error", reject);
    });
    req.setTimeout(120_000, () => req.destroy(new Error(`timeout: ${item.path}`)));
    req.on("error", reject);
    req.end();
  });
}
async function askHeld(port: number, item: Ask): Promise<Answer> {
  if (!item.conditional) return ask(port, item);
  const first = await ask(port, item);
  const etag = first.headers["etag"];
  return etag ? ask(port, item, { "if-none-match": etag }) : first;
}

// ---- the files and the addresses
function filesUnder(dir: string, at = dir): string[] {
  if (!existsSync(at)) return [];
  return readdirSync(at).flatMap((name) => {
    const path = join(at, name);
    return statSync(path).isDirectory() ? filesUnder(dir, path) : [relative(dir, path).split("\\").join("/")];
  });
}
const dist = { before: join(trees.before, "dist"), after: join(trees.after, "dist") };
const index = JSON.parse(readFileSync(join(trees.after, "data", "published", "site", "data", "index.json"), "utf8")) as Index;
const llmsText = readFileSync(join(dist.after, "llms.txt"), "utf8");
const llmsLinks = [...new Set([...llmsText.matchAll(/\]\((https:\/\/providers\.dev[^)\s]*)\)/g)].map((match) => { const url = new URL(match[1]!); return `${url.pathname}${url.search}`; }))];
const sitemapAddresses = filesUnder(dist.after).filter((name) => /^sitemap-[^/]+\.xml$/.test(name)).flatMap((name) => [...readFileSync(join(dist.after, name), "utf8").matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => new URL(match[1]!).pathname));
const asks = addresses({
  index, readme: readFileSync(join(ROOT, "README.md"), "utf8"),
  files: { before: filesUnder(dist.before), after: filesUnder(dist.after) },
  llmsLinks, sitemapAddresses,
});
const notFound = readFileSync(join(dist.after, "404.html"));
/** Every entry in full of a build's /data/entries/, by provider and model: the same entries in other shards are the same data. */
function entriesOf(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const dir = join(root, "data", "entries");
  if (!existsSync(dir)) return out;
  for (const provider of readdirSync(dir)) {
    for (const name of readdirSync(join(dir, provider))) {
      for (const [model, entry] of Object.entries(JSON.parse(readFileSync(join(dir, provider, name), "utf8")) as Record<string, unknown>)) out.set(`${provider}/${model}`, JSON.stringify(entry));
    }
  }
  return out;
}
const entries = { before: entriesOf(dist.before), after: entriesOf(dist.after) };
const entriesSame = entries.before.size === entries.after.size && [...entries.before].every(([ref, text]) => entries.after.get(ref) === text);
/** The summaries of a build, each without its shard: what the version covers but the shard. */
const summariesOf = (tree: string): Map<string, string> => new Map((JSON.parse(readFileSync(join(tree, "data", "published", "site", "data", "index.json"), "utf8")) as Index).entries.map((entry) => [entry.ref, JSON.stringify({ ...entry, shard: null })]));
const summaries = { before: summariesOf(trees.before), after: summariesOf(trees.after) };
const summariesDiffer = [...new Set([...summaries.before.keys(), ...summaries.after.keys()])].filter((ref) => summaries.before.get(ref) !== summaries.after.get(ref));

// ---- asking
interface Result { ask: Ask; before: Answer; after: Answer; differences: Difference[] }
/**
 * Per family: the addresses answered the same, those whose every difference the table allows, those with a difference
 * a note explains (and none unexplained), and the faults: a difference neither explains.
 */
interface FamilyReport { family: Family; asked: number; same: number; allowed: number; noted: Result[]; faults: Result[]; rows: Partial<Record<Row, number>>; notes: Partial<Record<Note, number>>; seconds: number; versionOnly: number }
const reports: FamilyReport[] = [];
const seo = { pages: 0, canonical: 0, robots: 0, title: 0, description: 0, canonicalSelf: 0, failures: [] as string[] };
const fileChecks = { asked: 0, same: 0, failures: [] as string[] };
const sitemapServed = new Set<string>();
const programs = new Map<string, { asked: number; same: number; allowed: number; outside: number; statuses: Set<string> }>();
const samples = new Map<Row | Note, string[]>();

const ports = { before: 0, after: 0 };
try {
  let since = performance.now();
  [ports.before, ports.after] = await Promise.all([startSite(trees.before), startSite(trees.after)]);
  timings["start both sites"] = seconds(since);
  for (const family of families) {
    since = performance.now();
    const items = asks.filter((item) => item.family === family);
    const report: FamilyReport = { family, asked: items.length, same: 0, allowed: 0, noted: [], faults: [], rows: {}, notes: {}, seconds: 0, versionOnly: 0 };
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < items.length) {
        const item = items[next++]!;
        const [before, after] = await Promise.all([askHeld(ports.before, item), askHeld(ports.after, item)]);
        const differences = compare(item, before, after, { notFound, entryBefore: (ref) => entries.before.get(ref), versions: { before: metas.before.dataset_version, after: metas.after.dataset_version } });
        const faults = differences.filter((difference) => difference.row === null && difference.note === null);
        const noted = differences.filter((difference) => difference.note !== null);
        const kind = differences.length === 0 ? "same" : faults.length > 0 ? "fault" : noted.length > 0 ? "noted" : "allowed";
        // The same answer but for the dataset version and the ETag made from it.
        if (differences.length > 0 && differences.every((difference) => difference.row === "version" || difference.row === "etag" || difference.note === "local")) report.versionOnly += 1;
        if (kind === "same") report.same += 1;
        else if (kind === "allowed") report.allowed += 1;
        else (kind === "fault" ? report.faults : report.noted).push({ ask: item, before, after, differences });
        const sample = (key: Row | Note): void => {
          const list = samples.get(key) ?? [];
          if (list.length < 3) list.push(`${item.method ?? "GET"} ${item.proto === "http" ? "http" : "https"}://${item.host ?? SITE_HOST}${item.path}`);
          samples.set(key, list);
        };
        for (const row of new Set(differences.flatMap((difference) => difference.row ? [difference.row] : []))) { report.rows[row] = (report.rows[row] ?? 0) + 1; sample(row); }
        for (const why of new Set(differences.flatMap((difference) => difference.note ? [difference.note] : []))) { report.notes[why] = (report.notes[why] ?? 0) + 1; sample(why); }
        if (family === "pages" && after.status === 200 && /html/.test(after.headers["content-type"] ?? "")) {
          const b = seoOf(before.body.toString()), a = seoOf(after.body.toString());
          seo.pages += 1;
          for (const key of ["canonical", "robots", "title", "description"] as const) {
            if (b[key] === a[key]) seo[key] += 1;
            else seo.failures.push(`${item.path}: ${key} ${JSON.stringify(b[key])} -> ${JSON.stringify(a[key])}`);
          }
          if (a.canonical === `https://${SITE_HOST}${item.path}` && a.robots === null) seo.canonicalSelf += 1;
          else seo.failures.push(`${item.path}: canonical ${JSON.stringify(a.canonical)}, robots ${JSON.stringify(a.robots)}`);
        }
        if (item.file) {
          fileChecks.asked += 1;
          if (after.status === 200 && after.body.equals(readFileSync(join(dist.after, item.file)))) {
            fileChecks.same += 1;
            if (family === "pages") sitemapServed.add(item.path);
          } else fileChecks.failures.push(`${item.path}: ${after.status}`);
        }
        if (item.who) {
          const entry = programs.get(item.who) ?? { asked: 0, same: 0, allowed: 0, outside: 0, statuses: new Set<string>() };
          entry.asked += 1;
          if (kind === "same") entry.same += 1;
          else if (kind === "allowed") entry.allowed += 1;
          else entry.outside += 1;
          entry.statuses.add(`${before.status}/${after.status}`);
          programs.set(item.who, entry);
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    report.seconds = seconds(since);
    reports.push(report);
    console.log(`${family}: ${report.asked} asked, ${report.same} the same, ${report.allowed} allowed, ${report.noted.length} explained outside the table, ${report.faults.length} faults, ${report.versionOnly} the same but the version (${report.seconds} s)`);
  }
} finally {
  stopSites();
  agent.destroy();
}

// ---- the report
const faultsAll = reports.flatMap((report) => report.faults);
const notedAll = reports.flatMap((report) => report.noted);
const sitemapMissing = families.includes("pages") ? sitemapAddresses.filter((path) => !sitemapServed.has(path)) : [];
const lines: string[] = [];
const n = (value: number): string => value.toLocaleString("en-US");
const say = (result: Result): string[] => [
  `- \`${result.ask.method ?? "GET"} ${result.ask.proto === "http" ? "http" : "https"}://${result.ask.host ?? SITE_HOST}${result.ask.path}\`${result.ask.headers ? ` ${JSON.stringify(result.ask.headers)}` : ""} (${result.ask.family})`,
  ...result.differences.map((difference) => `  - ${difference.aspect}: \`${difference.before.slice(0, 200)}\` → \`${difference.after.slice(0, 200)}\`${difference.row ? ` (row: ${difference.row})` : ""}${difference.note ? ` (note: ${difference.note})` : ""}`),
];
lines.push("# providers.dev before and after the switch, address by address", "");
lines.push(`- Before: \`${beforeCommit.slice(0, 7)}\`. After: \`${afterCommit.slice(0, 7)}\` and the working tree.`);
lines.push(`- One dataset and one instant: generated_at ${metas.after.generated_at}, both builds.`);
lines.push(`- Both sites under \`wrangler dev\` (local), asked with X-Forwarded-Proto as the edge sets it, ${concurrency} requests in flight to each.`);
lines.push(`- Time: ${Object.entries(timings).map(([name, value]) => `${name} ${value} s`).join(", ")}, asking ${n(Math.round(reports.reduce((sum, report) => sum + report.seconds, 0)))} s; ${n(seconds(started))} s in all.`, "");
lines.push("## By family", "", "\"The same but the version\": the answer differs only in the dataset version and the ETag (counted also in the column of its kind).", "", "| Family | Asked | The same | Allowed by the table | Explained outside the table | Faults | The same but the version | Seconds |", "|---|---:|---:|---:|---:|---:|---:|---:|");
for (const report of reports) lines.push(`| ${report.family} | ${n(report.asked)} | ${n(report.same)} | ${n(report.allowed)} | ${n(report.noted.length)} | ${n(report.faults.length)} | ${n(report.versionOnly)} | ${report.seconds} |`);
const total = (key: "asked" | "same" | "allowed"): number => reports.reduce((sum, report) => sum + report[key], 0);
lines.push(`| **all** | ${n(total("asked"))} | ${n(total("same"))} | ${n(total("allowed"))} | ${n(notedAll.length)} | ${n(faultsAll.length)} | ${n(reports.reduce((sum, report) => sum + report.versionOnly, 0))} | |`, "");
lines.push("## Differences by row of the allowed table", "", "An address counts once in each row one of its differences falls in.", "", `| Row | ${reports.map((report) => report.family).join(" | ")} | Example |`, `|---|${reports.map(() => "---:").join("|")}|---|`);
for (const row of Object.keys(ROWS) as Row[]) lines.push(`| ${ROWS[row]} | ${reports.map((report) => n(report.rows[row] ?? 0)).join(" | ")} | ${(samples.get(row) ?? []).slice(0, 1).map((sample) => `\`${sample}\``).join("")} |`);
lines.push("", "## Differences outside the table, explained", "", "Not allowed by the table. Each has a cause; the owner accepts it as a row, or it is fixed.", "", `| Note | ${reports.map((report) => report.family).join(" | ")} | Example |`, `|---|${reports.map(() => "---:").join("|")}|---|`);
for (const why of Object.keys(NOTES) as Note[]) lines.push(`| ${NOTES[why]} | ${reports.map((report) => n(report.notes[why] ?? 0)).join(" | ")} | ${(samples.get(why) ?? []).slice(0, 1).map((sample) => `\`${sample}\``).join("")} |`);
lines.push("", "## SEO", "");
lines.push(`- Pages asked as HTML: ${n(seo.pages)}. The same canonical link before and after: ${n(seo.canonical)}; robots meta: ${n(seo.robots)}; title: ${n(seo.title)}; description: ${n(seo.description)}.`);
lines.push(`- Pages whose canonical is their own address on https://${SITE_HOST} with no robots meta, after: ${n(seo.canonicalSelf)}.`);
lines.push(`- Pages and twins answering 200 with their built file, after: ${n(fileChecks.same)} of ${n(fileChecks.asked)}.`);
lines.push(`- Addresses of the sitemaps: ${n(sitemapAddresses.length)}; not answered 200 with their file: ${n(sitemapMissing.length)}${sitemapMissing.length ? ` (${sitemapMissing.slice(0, 10).join(", ")})` : ""}.`);
for (const failure of [...seo.failures, ...fileChecks.failures].slice(0, 50)) lines.push(`  - ${failure}`);
lines.push(`- Every entry in full in /data/entries/, whatever its shard: ${n(entries.before.size)} before, ${n(entries.after.size)} after, ${entriesSame ? "each the same" : "NOT the same"}.`);
lines.push(`- Every summary of the index but its \`shard\`: ${n(summaries.before.size)} before, ${n(summaries.after.size)} after, ${summariesDiffer.length === 0 ? "each the same" : `${n(summariesDiffer.length)} differ (${summariesDiffer.slice(0, 5).join(", ")})`}. Dataset version: \`${metas.before.dataset_version}\` before, \`${metas.after.dataset_version}\` after.`);
lines.push("", "## Our programs' requests", "", "| Who | Asked | The same | Allowed | Outside | Status before/after |", "|---|---:|---:|---:|---:|---|");
for (const [who, entry] of programs) lines.push(`| ${who} | ${n(entry.asked)} | ${n(entry.same)} | ${n(entry.allowed)} | ${n(entry.outside)} | ${[...entry.statuses].join(", ")} |`);
lines.push("", "## Faults: differences nothing explains", "");
if (faultsAll.length === 0) lines.push("None.");
for (const result of faultsAll) lines.push(...say(result));
lines.push("", "## Every address explained outside the table", "");
if (notedAll.length === 0) lines.push("None.");
for (const result of notedAll.slice(0, 400)) lines.push(...say(result));
if (notedAll.length > 400) lines.push(`- … and ${n(notedAll.length - 400)} more of the same notes.`);
const reportFile = join(work, "report.md");
writeFileSync(reportFile, `${lines.join("\n")}\n`);
// The answers of each fault, for a closer look.
const dump = join(work, "faults");
rmSync(dump, { recursive: true, force: true });
faultsAll.slice(0, 200).forEach((result, at) => {
  mkdirSync(dump, { recursive: true });
  writeFileSync(join(dump, `${at}.before`), result.before.body);
  writeFileSync(join(dump, `${at}.after`), result.after.body);
  writeFileSync(join(dump, `${at}.json`), JSON.stringify({ ask: result.ask, before: { status: result.before.status, headers: result.before.headers }, after: { status: result.after.status, headers: result.after.headers }, differences: result.differences }, null, 2));
});
console.log(`Report: ${reportFile}. ${faultsAll.length} faults; ${notedAll.length} addresses explained outside the table.`);
process.exitCode = entriesSame && summariesDiffer.length === 0 && faultsAll.length === 0 && seo.failures.length === 0 && fileChecks.failures.length === 0 && sitemapMissing.length === 0 ? 0 : 1;
