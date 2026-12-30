// npm run check:clients: consistency check over providers.dev's /api/v3/* readings.
// Reports API version, dataset version, each client checkout's pinned examples.json SHA-256 checksum,
// gateway `adds: null` rows, and route/case differences.
// The Provimux column reads the gateway's negotiated protocol-3 list (or a saved one); a gateway given that serves no
// list, or of which nothing is compared, fails the run. With no gateway (--header-only alone) it is not read.
// The two Pi columns (unless --header-only) read each checkout through its own production functions, in an isolated
// process that refuses every request: pi-cache-keeper's shownValues on every route, pi-provimux's combineRoute,
// piCostOf and toPiModel on a gateway's routes. Both are compared with providers.dev's own expectation
// (scripts/lib/clients-check/pi-expected.ts); a missing function, case, column or field fails the run (exit 2), and so
// does a full run that compares no positive value in a column. --only states which cases each column compared.
// A full run also asks both clients, for every entry, what `cache_management` of /api/v3/entries states
// (scripts/lib/clients-check/cache-management.ts): a difference fails the run, and so does a release or a limit the
// published rules name that is not the one of the checkouts and the gateway given.
// Sends no model request, reads no credential, never touches ~/.pi, and refuses ports 8317 and 8787.
// Not part of `npm run check` or Publish: run by hand.
//
//   npm run check:clients -- [--api <url>] [--published <v3-dir> | --dataset <dir>]
//                            [--provimux <binary> | --gateway-answers <file>] [--provimux-repo <dir>]
//                            [--port <port>] [--pi-provimux <dir>] [--pi-cache-keeper <dir>]
//                            [--together-alias] [--header-only] [--out <dir>] [--json <file>] [--only <provider or ref>]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { splitRef } from "../src/core/resolve.ts";
import {
  collectExamplesChecksums,
  datasetFromV3,
  fetchV3Answers,
  loadV3Answers,
  loadV3Published,
  saveV3Answers,
  verifiedSnapshot,
  type V3Answers,
} from "./lib/clients-check/answers.ts";
import { managementReport, type ClientManagement } from "./lib/clients-check/cache-management.ts";
import { clientFile } from "./lib/clients-check/client-files.ts";
import { CLIENT_MODULES, type Job, type JobResult } from "./lib/clients-check/client-runner.ts";
import { COLUMNS, FAILING, NO_EXPECTED, NOT_LISTED, type Column } from "./lib/clients-check/compare.ts";
import { SCRATCH_ACCOUNTS, scratchAccountsWithTogetherAlias, TOGETHER_ALIAS_BASE_URL, TOGETHER_PRIMARY_BASE_URL } from "./lib/clients-check/gateway-fixtures.ts";
import type { GatewayAnswers, GatewayRow } from "./lib/clients-check/gateway-protocol.ts";
import { loadGatewayAnswers, savedAnswer, sourceText } from "./lib/clients-check/gateway-saved.ts";
import { readScratchGateway } from "./lib/clients-check/gateway.ts";
import {
  appliesTo,
  assertUniqueCases,
  COLUMN_FIELDS,
  countCase,
  coverageProblems,
  differencesOf,
  emptyCoverage,
  expectedCells,
  PI_COLUMNS,
  readResults,
  type CaseResult,
  type PiCase,
  type PiColumn,
  type PiCoverage,
} from "./lib/clients-check/pi-columns.ts";
import { expectedOf, readingIndex, requestOf, type PiRoute } from "./lib/clients-check/pi-expected.ts";
import { accountMarkerProblems, addsNullRows, gatewayDifferences, gatewayRows, provimuxColumn, provimuxEntryOf, rowCounts, unroutedRows } from "./lib/clients-check/provimux-names.ts";
import { emptyCounts, reportText, type Difference, type PiHeader, type Report } from "./lib/clients-check/report.ts";
import { GROUPS, routesOf, unreachedSubscriptions, type Group } from "./lib/clients-check/routes.ts";
import type { Route } from "./lib/reference-reader.ts";

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
const log = (line: string) => process.stderr.write(`${line}\n`);

const { values: args } = parseArgs({
  options: {
    api: { type: "string" },
    published: { type: "string" },
    dataset: { type: "string" },
    "gateway-answers": { type: "string" },
    provimux: { type: "string" },
    "provimux-repo": { type: "string", default: resolve(ROOT, "..", "provimux") },
    port: { type: "string" },
    "pi-provimux": { type: "string", default: resolve(ROOT, "..", "pi-provimux") },
    "pi-cache-keeper": { type: "string", default: resolve(ROOT, "..", "pi-cache-keeper") },
    "together-alias": { type: "boolean", default: false },
    "header-only": { type: "boolean", default: false },
    out: { type: "string" },
    json: { type: "string" },
    only: { type: "string" },
  },
});

/** Which columns read which groups of routes. */
const READS: Record<Column, ReadonlySet<Group>> = {
  provimux: new Set(["provimux_login", "provimux_key"]),
  pi_provimux: new Set(["provimux_login", "provimux_key", "fallback", "no_entry"]),
  pi_cache_keeper: new Set(["pi_key", "pi_login", "provimux_login", "provimux_key", "fallback", "no_entry"]),
};

function head(dir: string): string {
  if (!existsSync(dir)) return "absent";
  try {
    const commit = execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["-C", dir, "status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).trim() !== "";
    return dirty ? `${commit} with changes not committed` : commit;
  } catch {
    return "unknown";
  }
}

/** A route as the Pi columns read it: each gateway account with the billing mode the gateway states (none here: null). */
function piRouteOf(route: Route): PiRoute {
  return route.kind === "provimux"
    ? { kind: "provimux", model: route.model, accounts: route.accounts.map((account) => ({ ...account, billing_mode: null })) }
    : route;
}

/**
 * The request facts every case is read with, the same for providers.dev and both clients, stated because the routes do
 * not have them: the global region, and on Alibaba's entries the implicit cache. They are listed in the report apart
 * from what is published.
 */
const SYNTHETIC = { region: "global", alibabaImplicitCache: true } as const;

/** The request facts the cases were given that nothing published states, counted: listed apart in the report. */
function syntheticSummary(cases: readonly PiCase[]): PiHeader["synthetic"] {
  const count = (values: Array<string | null>) => {
    const out: Record<string, number> = {};
    for (const value of values) out[value ?? "none"] = (out[value ?? "none"] ?? 0) + 1;
    return out;
  };
  const accounts = cases.flatMap((one) => (one.route.kind === "provimux" ? one.route.accounts : []));
  return {
    cases: cases.length,
    region: count(cases.map((one) => one.request.region)),
    request_option: count(cases.map((one) => one.request.request_option)),
    api: count(cases.map((one) => one.request.api)),
    billing_mode_stated: accounts.filter((account) => account.billing_mode !== null).length,
    gateway_accounts: accounts.length,
    claude_block: cases.filter((one) => one.request.claude_block !== null).length,
  };
}

async function main(): Promise<number> {
  const headerOnly = args["header-only"];
  if (!headerOnly) {
    for (const [option, dir, modules] of [
      ["--pi-provimux", args["pi-provimux"], CLIENT_MODULES.pi_provimux],
      ["--pi-cache-keeper", args["pi-cache-keeper"], CLIENT_MODULES.pi_cache_keeper],
    ] as const) {
      if (!existsSync(join(dir, "node_modules"))) {
        throw new Error(`${option} ${dir}: no checkout with dependencies installed (npm ci); pass --header-only to check v3 metadata, examples.json checksums, and adds: null`);
      }
      const absent = Object.keys(modules).filter((file) => !existsSync(clientFile(dir, file)));
      if (absent.length > 0) {
        throw new Error(`${option} ${dir}: no ${absent.join(", ")}, which the check reads the client through; pass --header-only to verify v3 metadata, examples.json checksums, and gateway adds: null without the clients`);
      }
    }
    if (!args["gateway-answers"] && !args.provimux) {
      throw new Error("--provimux <binary> (a Provimux of the commit to check), --gateway-answers <file> (a saved answer), or --header-only");
    }
  }

  const out = resolve(args.out ?? mkdtempSync(join(tmpdir(), "check-clients-")));
  mkdirSync(out, { recursive: true });

  const v3: V3Answers = args.published
    ? loadV3Published(resolve(args.published))
    : args.dataset
      ? loadV3Answers(resolve(args.dataset))
      : await fetchV3Answers(args.api ? { baseUrl: args.api } : {});

  log(
    `providers.dev: API v${v3.api_version} (contract ${v3.meta.contract_version}), dataset ${v3.meta.dataset_version} of ${v3.meta.generated_at}, ${v3.entries.length} entries, ${v3.readings.length} reading providers`,
  );

  const checksums = collectExamplesChecksums(v3.examples_sha256, {
    provimux: resolve(args["provimux-repo"]),
    piProvimux: resolve(args["pi-provimux"]),
    piCacheKeeper: resolve(args["pi-cache-keeper"]),
  });

  const accounts = args["together-alias"] ? scratchAccountsWithTogetherAlias() : SCRATCH_ACCOUNTS;
  const dataset = datasetFromV3(v3);
  const keyModels: Record<string, string[]> = {};
  for (const [provider, account] of Object.entries(accounts)) {
    if (account.key) {
      keyModels[provider] = v3.entries.filter((one) => one.provider === provider).map((one) => one.model).sort();
    }
  }

  const gateway: GatewayAnswers | null = args["gateway-answers"]
    ? loadGatewayAnswers(resolve(args["gateway-answers"]))
    : args.provimux
      ? await readScratchGateway(resolve(args.provimux), log, {
          port: args.port ? Number(args.port) : undefined,
          keyModels,
          accounts,
          readings: { meta: v3.meta, readings: v3.readings },
        })
      : null;

  saveV3Answers(join(out, "providers.dev"), v3);
  // What the gateway served, as served, with where it came from: --gateway-answers reads it back.
  if (gateway) writeFileSync(join(out, "provimux-entries.json"), `${JSON.stringify(savedAnswer(gateway))}\n`);

  const allRoutes = routesOf(dataset);
  const routes = args.only ? routesOf(dataset, args.only) : allRoutes;
  if (routes.length === 0) throw new Error(`--only ${args.only ?? ""}: no route is in that scope (name a provider, a Pi provider or a ref)`);
  log(`${routes.length} routes, ${routes.reduce((sum, one) => sum + one.cases.length, 0)} cases${args.only ? ` (--only ${args.only})` : ""}`);

  // Every case, with the request all three readers are given; a route id twice, or a case twice, stops the run.
  const snapshot = verifiedSnapshot(v3);
  if (!snapshot) throw new Error("the v3 answers were not verified as one snapshot: they cannot be handed to the clients");
  const index = readingIndex(v3.meta, v3.readings);
  const cases: PiCase[] = routes.flatMap((checked) => {
    const route = piRouteOf(checked.route);
    return checked.cases.map(({ label, situation }) => ({ id: checked.id, group: checked.group, label, route, request: requestOf(index, route, situation, SYNTHETIC) }));
  });
  assertUniqueCases(cases);
  const coverage = Object.fromEntries(PI_COLUMNS.map((column) => {
    const expectedCases = cases.filter((one) => appliesTo(one.route, column)).length;
    return [column, emptyCoverage(headerOnly ? "not run" : expectedCases === 0 ? "no case in scope" : "compared", expectedCases)];
  })) as Record<PiColumn, PiCoverage>;

  let results: CaseResult[] | null = null;
  let catalogs: JobResult["catalogs"] | null = null;
  let management: ClientManagement | null = null;
  if (!headerOnly) {
    // The clients' job folder: this run's own, removed however the job ends (a failed process, a result that cannot be
    // read), never anything else of TMPDIR, nor --out.
    const scratch = mkdtempSync(join(tmpdir(), "check-clients-pi-"));
    try {
      mkdirSync(join(scratch, "home"));
      mkdirSync(join(scratch, "agent"));
      const job: Job = {
        answersDir: join(out, "providers.dev"),
        snapshot,
        piProvimux: resolve(args["pi-provimux"]),
        piCacheKeeper: resolve(args["pi-cache-keeper"]),
        cases,
        management: args.only
          ? null
          : { piProviders: join(ROOT, "data", "pi", "providers"), gatewayList: gateway?.protocol === "protocol 3" ? gateway.served as Record<string, unknown> : null },
        out: join(scratch, "result.json"),
      };
      writeFileSync(join(scratch, "job.json"), JSON.stringify(job));
      const run = spawnSync(process.execPath, ["--no-warnings", join(ROOT, "scripts", "lib", "clients-check", "client-runner.ts"), join(scratch, "job.json")], {
        env: { PATH: process.env.PATH ?? "", HOME: join(scratch, "home"), PI_CODING_AGENT_DIR: join(scratch, "agent"), TMPDIR: scratch },
        stdio: ["ignore", "inherit", "inherit"],
        maxBuffer: 1 << 30,
      });
      if (run.status !== 0) throw new Error(`the clients' process failed (${run.status ?? run.signal})`);
      const raw = JSON.parse(readFileSync(job.out, "utf8")) as JobResult;
      results = readResults(cases, raw);
      catalogs = raw.catalogs;
      management = raw.management;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  const list = gateway?.list ?? null;
  const addsNull = list ? addsNullRows(list) : null;
  const version = gateway ? `${gateway.gateway.version ?? ""} ${gateway.gateway.commit ?? ""}`.trim() : "";
  const provimuxLabel = !gateway
    ? `checkout ${head(args["provimux-repo"])}`
    : gateway.source.kind === "saved"
      ? `saved answer${version ? ` stating ${version}` : ""}`
      : version || "of no version line";

  const report: Report = {
    header: {
      api_version: v3.api_version,
      contract_version: v3.meta.contract_version,
      dataset_version: v3.meta.dataset_version,
      generated_at: v3.meta.generated_at,
      provimux: provimuxLabel,
      gateway: { state: "not read", reason: null, protocol: null, source: null, served_sha256: null, rows: null, unrouted: null },
      pi_provimux: head(args["pi-provimux"]),
      pi_cache_keeper: head(args["pi-cache-keeper"]),
      examples_sha256: checksums,
      adds_null: addsNull,
      run_at: new Date().toISOString(),
      pi: { scope: args.only ?? null, columns: { pi_provimux: { ...coverage.pi_provimux, problems: [] }, pi_cache_keeper: { ...coverage.pi_cache_keeper, problems: [] } }, synthetic: syntheticSummary(cases), tracked: [], catalogs: null },
      management: management && managementReport(v3, management, gateway?.gateway.version ?? null),
    },
    table: Object.fromEntries(
      GROUPS.map((group) => [
        group,
        { routes: 0, cases: 0, columns: Object.fromEntries(COLUMNS.map((column) => [column, READS[column].has(group) ? 0 : null])) },
      ]),
    ) as Report["table"],
    counts: emptyCounts(),
    unreached_subscription_entries: unreachedSubscriptions(dataset, allRoutes),
    differences: [],
    notes: [
      "providers.dev's values are read from /api/v3/readings/{provider} (src/core/v3/readings.ts) with Cache-Control: no-cache and zero unknown query parameters.",
      "Header examples.json SHA-256 checksums compare each client repository's pinned fixture against /api/v3/examples.json.",
      "Gateway account rows with adds: null (unknown rewrite reach) are counted and sampled directly in the header instead of being skipped silently.",
      ...(args["together-alias"]
        ? [`Scratch gateway account inventory uses the isolated Together alias (${TOGETHER_ALIAS_BASE_URL}) in place of ${TOGETHER_PRIMARY_BASE_URL}.`]
        : []),
      ...(headerOnly
        ? ["Ran with --header-only: verified /api/v3/* metadata, client examples.json checksums, route inventory, and any supplied gateway answer. Neither Pi column was run: their cells are unread."]
        : [
            `Each client reads the saved answers once, through its own readings code (parseMeta, parseProviderReadings, createReadingsCatalog), into a catalog of the snapshot the run verified with every provider of the directory. pi-cache-keeper is read through shownValues on every route (${COLUMN_FIELDS.pi_cache_keeper.join(", ")}). pi-provimux is read on a gateway's routes only: its estimate (combineRoute: ${COLUMN_FIELDS.pi_provimux.filter((field) => !field.startsWith("model.")).join(", ")}), compared as it is, and the model it registers in Pi (toPiModel with piCostOf's cost, the tier of the case's input: ${COLUMN_FIELDS.pi_provimux.filter((field) => field.startsWith("model.")).join(", ")}).`,
            "providers.dev's value: each candidate evaluated by src/core/v3/readings.ts evaluateReading with its own account's adds and billing mode; one candidate keeps every meter it states; several (R8) give the smallest limit and lifetime, the whole card of the dearest (none where an input is unknown), agreed scalars and shared list items; a candidate nothing is known of leaves every value unknown. Never a client's code.",
            "The registered model's cache write is the input rate where no price of any entry of the route states a cache-write rate and the request is not on the Messages API; elsewhere it is the published rate, or unknown. pi-provimux's estimate and pi-cache-keeper keep an unpublished cache write unknown.",
            "A 0 agrees with unknown only in the six numbers of the model pi-provimux registers in Pi (Pi needs a number); its estimate and every pi-cache-keeper value are compared as they are, null apart from 0 and []. Lists compare as sets. The model's levels are Pi's (none, minimal, low, medium, high, xhigh, max), none where the levels are unknown; its kinds of input are piInput's.",
          ]),
      ...(management
        ? ["cache_management of /api/v3/entries: each entry's four answers against the clients' own code (scripts/lib/clients-check/cache-management.ts). Asked = an entry a request of the clients leads to. Not reached = none does (directly: no model of Pi's catalog on a format the extension sends, or only one that several entries may answer; through Provimux: no account of the gateway that is expected to answer with it), and the site must say false there. Pi's models are those of this checkout's data/pi/providers, so run it on the publication this checkout builds."]
        : []),
      `Provimux names: "${NO_EXPECTED}" and "${NOT_LISTED}" are listed without failing the run; "not held" fails.`,
      ...(gateway?.protocol === "protocol 3"
        ? ["Provimux names reads gateway protocol 3 (GET /v1/models with X-Provimux-Protocol: 3): per account, the forecast's answered entries, else its expected one, and what it adds. A forecast that is null (withheld) or cannot be read is never taken for an entry: it is missing. billing_mode is not compared."]
        : gateway?.protocol === "contract 2"
          ? ["Provimux names reads contract 2 (GET /v1/models?include=entries) of a gateway older than protocol 3."]
          : []),
    ],
  };

  const casesOf = new Map<string, number>();
  const markers = list ? accountMarkerProblems(list) : new Map<GatewayRow, string>();
  const readRows = new Set<GatewayRow>();
  const inScope = new Set<string>();
  let provimuxRoutes = 0;
  const add = (difference: Difference) => {
    report.differences.push(difference);
    report.counts[difference.column][difference.group][difference.kind] += 1;
    if (FAILING.has(difference.kind)) (report.table[difference.group].columns[difference.column] as number) += 1;
  };

  // The Pi columns: each applicable column of each case, every field, against providers.dev's expectation.
  const tracked = new Map<string, PiHeader["tracked"][number]>();
  if (results) {
    for (const [i, one] of cases.entries()) {
      const expected = expectedOf(index, one.route, one.request);
      const date = one.label.startsWith("at ") ? tracked.get(one.label) ?? { label: one.label, cases: 0, failing: { pi_provimux: 0, pi_cache_keeper: 0 } } : null;
      if (date) {
        date.cases += 1;
        tracked.set(one.label, date);
      }
      for (const column of PI_COLUMNS) {
        const got = results[i]![column];
        if (!got) continue;
        const want = expectedCells(column, expected);
        const differences = differencesOf(column, want, got);
        countCase(coverage[column], column, expected, want, got, differences);
        for (const { field, kind, expected: wanted, got: had } of differences) {
          add({ kind, column, group: one.group, route: one.id, case: one.label, field, expected: wanted, got: had });
          if (date) date.failing[column] += 1;
        }
      }
    }
  }

  for (const checked of routes) {
    report.table[checked.group].routes += 1;
    report.table[checked.group].cases += checked.cases.length;
    casesOf.set(`${checked.group} ${checked.id}`, checked.cases.length);
    const ref = READS.provimux.has(checked.group) ? provimuxEntryOf(checked.route) : null;
    if (ref) {
      provimuxRoutes += 1;
      inScope.add(splitRef(ref)?.provider ?? "");
    }
    if (ref && list) {
      const rows = gatewayRows(dataset, list, ref);
      for (const one of rows) readRows.add(one.row);
      const account = accounts[splitRef(ref)?.provider ?? ""];
      if (rows.length === 0) {
        add({ kind: account?.vendorList ? NOT_LISTED : "not held", column: "provimux", group: checked.group, route: checked.id, case: "every case", field: null, expected: null, got: null });
      }
      for (const one of gatewayDifferences(dataset, ref, rows, account?.choice === true, markers)) {
        add({ ...one, column: "provimux", group: checked.group, route: checked.id });
      }
    }
  }
  // The rows no route read: one that names another provider's entry fails; the others are counted and shown.
  const unrouted = list ? unroutedRows(dataset, list, readRows, inScope) : null;
  for (const one of unrouted?.differences ?? []) add({ ...one, column: "provimux" });
  const column = provimuxColumn(gateway, { routes: provimuxRoutes, rowsRead: readRows.size });
  report.header.gateway = {
    state: column.state,
    reason: column.reason,
    protocol: gateway?.protocol ?? null,
    source: gateway ? sourceText(gateway) : null,
    served_sha256: gateway?.served_sha256 ?? null,
    rows: list ? { ...rowCounts(list), read_by_routes: readRows.size } : null,
    unrouted: unrouted?.summary ?? null,
  };
  if (column.state === "not read") report.notes.push(`Provimux names: not read. ${column.reason ?? ""}; nothing of the gateway is compared, and the run neither passes nor fails on it.`);
  else if (column.fails) report.notes.push(`Provimux names: ${column.state}, ${column.reason ?? ""}. A gateway was given, so the run fails: nothing of it was compared.`);

  const piProblems: string[] = [];
  for (const column of PI_COLUMNS) {
    const problems = coverageProblems(column, coverage[column], !args.only);
    report.header.pi!.columns[column] = { ...coverage[column], problems };
    piProblems.push(...problems.map((problem) => `${column}: ${problem}`));
  }
  report.header.pi!.tracked = [...tracked.values()];
  report.header.pi!.catalogs = catalogs;
  if (piProblems.length > 0) report.notes.push(`The Pi columns' coverage does not show they ran (${piProblems.join("; ")}): the run fails.`);

  const text = reportText(report, casesOf);
  writeFileSync(join(out, "report.txt"), text);
  writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (args.json) writeFileSync(resolve(args.json), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${text.split("\n").slice(0, 60).join("\n")}\n`);
  log(`\nThe report: ${join(out, "report.txt")} (and report.json); the v3 answers it read: ${join(out, "providers.dev")}.`);
  const managementFails = report.header.management != null && report.header.management.differences.length + report.header.management.problems.length > 0;
  const checksumMismatch = [checksums.provimux, checksums.pi_provimux, checksums.pi_cache_keeper].some((sha) => sha !== null && sha !== checksums.site);
  return report.differences.some((one) => FAILING.has(one.kind)) || checksumMismatch || column.fails || piProblems.length > 0 || managementFails ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    log(`check:clients: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  },
);
