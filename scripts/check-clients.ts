// npm run check:clients: consistency check over providers.dev's /api/v3/* readings.
// Reports API version, dataset version, each client checkout's pinned examples.json SHA-256 checksum,
// gateway `adds: null` rows, and (when client seams + gateway answers are supplied) route/case differences.
// Sends no model request, reads no credential, never touches ~/.pi, and refuses ports 8317 and 8787.
// Not part of `npm run check` or Publish: run by hand.
//
//   npm run check:clients -- [--api <url>] [--published <v3-dir> | --dataset <dir>]
//                            [--provimux <binary> | --gateway-answers <file>] [--provimux-repo <dir>]
//                            [--port <port>] [--pi-provimux <dir>] [--pi-cache-keeper <dir>]
//                            [--header-only] [--out <dir>] [--json <file>] [--only <provider or ref>]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { splitRef } from "../src/core/reading.ts";
import type { ReadingJSON } from "../src/core/v3/contract.ts";
import { derivePiPairs } from "../src/core/v3/projection.ts";
import { evaluateReading } from "../src/core/v3/readings.ts";
import { expandCache } from "../src/core/v3/select.ts";
import {
  collectExamplesChecksums,
  datasetFromV3,
  fetchV3Answers,
  loadV3Answers,
  loadV3Published,
  saveV3Answers,
  type V3Answers,
} from "./lib/clients-check/answers.ts";
import { SEAMS, type Job, type JobResult } from "./lib/clients-check/client-runner.ts";
import {
  COLUMNS,
  differenceOf,
  FAILING,
  FIELDS,
  NO_EXPECTED,
  NOT_LISTED,
  PI_INPUT_KINDS,
  ZERO_IS_UNKNOWN,
  type Cell,
  type Column,
  type ColumnValues,
  type Field,
  type ValueField,
} from "./lib/clients-check/compare.ts";
import { loadGatewayAnswers, readScratchGateway, SCRATCH_ACCOUNTS, type GatewayAnswers } from "./lib/clients-check/gateway.ts";
import { addsNullRows, contract2Differences, contract2Rows, provimuxEntryOf } from "./lib/clients-check/provimux-names.ts";
import { emptyCounts, reportText, type Difference, type Report } from "./lib/clients-check/report.ts";
import { GROUPS, routesOf, unreachedSubscriptions, type CheckedRoute, type Group } from "./lib/clients-check/routes.ts";
import type { Route, Situation } from "./lib/reference-reader.ts";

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

function sameValue(a: Cell, b: Cell): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

interface ScopedReading {
  provider: string;
  reading: ReadingJSON;
}

/** Combine per-account v3 readings into a single expected cell map for a route and situation. */
function expectedFromV3(
  byRef: ReadonlyMap<string, ScopedReading>,
  piMap: ReadonlyMap<string, ScopedReading[]>,
  generatedAt: string,
  route: Route,
  situation: Situation,
): Record<ValueField, Cell> {
  const empty: Record<ValueField, Cell> = {
    access: null,
    billing: null,
    price_from: null,
    "price.input": null,
    "price.output": null,
    "price.cache_read": null,
    "price.cache_write": null,
    window: null,
    max_output: null,
    lifetime_s: null,
    long_retention: null,
    reasoning_levels: null,
    input_kinds: null,
  };
  const targets: Array<{ provider: string; reading: ReadingJSON; adds: Record<string, string> | null; client: string | null }> = [];
  if (route.kind === "provimux") {
    for (const account of route.accounts) {
      const refs = account.answered.length > 0 ? account.answered : account.expected ? [account.expected] : [];
      if (refs.length === 0) return empty;
      for (const ref of refs) {
        const scoped = byRef.get(ref);
        if (!scoped) return empty;
        targets.push({ provider: scoped.provider, reading: scoped.reading, adds: account.adds, client: "agent+cliproxyapi" });
      }
    }
  } else {
    const signIn = route.kind === "pi_key" ? "api_key" : "login";
    const found = piMap.get(`${route.pi_provider}\0${signIn}\0${route.pi_model}`) ?? [];
    for (const scoped of found) targets.push({ provider: scoped.provider, reading: scoped.reading, adds: {}, client: "pi" });
  }
  if (targets.length === 0) return empty;

  const evals = targets.map(({ provider, reading, adds, client }) => {
    const unknownRewrite = adds === null;
    const addedHint = adds?.["cache.retention"];
    const cacheHint = unknownRewrite ? "none" : (situation.lifetime ?? addedHint ?? "none");
    const facts = {
      at: situation.at,
      api: situation.api ?? reading.apis?.[0] ?? undefined,
      service_tier: situation.service_tier ?? "standard",
      batch: false,
      input_tokens: situation.input_tokens,
      region: "global",
      cache_hint: cacheHint,
      billing_mode: reading.access === "subscription" ? "included" : undefined,
      ...(provider === "alibaba" || provider === "alibaba-cn" ? { request_option: "cache:implicit" } : {}),
    };
    const out = evaluateReading(reading, facts, generatedAt, client, unknownRewrite);
    const longId = expandCache(reading.cache).long_profile;
    return {
      access: out.access,
      billing: out.billing,
      price_from: out.reference_ref,
      "price.input": out.price[0] ?? null,
      "price.output": out.price[1] ?? null,
      "price.cache_read": out.price[2] ?? null,
      "price.cache_write": out.price[3] ?? null,
      window: out.limits.input_window,
      max_output: out.limits.max_output,
      lifetime_s: out.rely_on_s,
      long_retention: longId,
      reasoning_levels: out.registration.effort_levels,
      input_kinds: out.registration.input_kinds,
    } satisfies Record<ValueField, Cell>;
  });

  const shared = (field: ValueField): Cell => {
    const first = evals[0]![field];
    return evals.every((item) => sameValue(item[field], first)) ? first : null;
  };
  const intersectList = (field: "reasoning_levels" | "input_kinds"): string[] | null => {
    const lists = evals.map((item) => item[field]);
    if (lists.some((item) => !Array.isArray(item))) return null;
    const typed = lists as string[][];
    const common = typed[0]!.filter((value) => typed.every((list) => list.includes(value)));
    if (common.length === 0) return typed.every((list) => list.length === 0) ? [] : null;
    return common;
  };
  const minNum = (field: "lifetime_s"): number | null => {
    const nums = evals.map((item) => item[field]);
    return nums.every((value): value is number => typeof value === "number") ? Math.min(...nums) : null;
  };
  const maxNum = (field: "price.cache_write"): number | null => {
    const nums = evals.map((item) => item[field]);
    return nums.every((value): value is number => typeof value === "number") ? Math.max(...nums) : null;
  };
  return {
    access: shared("access"),
    billing: shared("billing"),
    price_from: shared("price_from"),
    "price.input": shared("price.input"),
    "price.output": shared("price.output"),
    "price.cache_read": shared("price.cache_read"),
    "price.cache_write": maxNum("price.cache_write"),
    window: shared("window"),
    max_output: shared("max_output"),
    lifetime_s: minNum("lifetime_s"),
    long_retention: shared("long_retention"),
    reasoning_levels: intersectList("reasoning_levels"),
    input_kinds: intersectList("input_kinds"),
  };
}

async function main(): Promise<number> {
  const headerOnly = args["header-only"];
  if (!headerOnly) {
    for (const [option, dir, [file]] of [
      ["--pi-provimux", args["pi-provimux"], SEAMS.piProvimux],
      ["--pi-cache-keeper", args["pi-cache-keeper"], SEAMS.piCacheKeeper],
    ] as const) {
      if (!existsSync(join(dir, "node_modules"))) {
        throw new Error(`${option} ${dir}: no checkout with dependencies installed (npm ci); pass --header-only to check v3 metadata, examples.json checksums, and adds: null`);
      }
      if (!existsSync(join(dir, file))) {
        throw new Error(`${option} ${dir}: no ${file} seam; pass --header-only to verify v3 metadata, examples.json checksums, and gateway adds: null without legacy seams`);
      }
    }
    if (!args["gateway-answers"] && !args.provimux) {
      throw new Error("--provimux <binary> (a Provimux of the commit to check), --gateway-answers <file> (a saved answer), or --header-only");
    }
  }

  const out = resolve(args.out ?? mkdtempSync(join(tmpdir(), "check-clients-")));
  mkdirSync(out, { recursive: true });
  const localPiDir = join(ROOT, "data", "pi", "providers");

  const v3: V3Answers = args.published
    ? loadV3Published(resolve(args.published), localPiDir)
    : args.dataset
      ? loadV3Answers(resolve(args.dataset), localPiDir)
      : await fetchV3Answers({ ...(args.api ? { baseUrl: args.api } : {}), includePiModels: !headerOnly });

  log(
    `providers.dev: API v${v3.api_version} (contract ${v3.meta.contract_version}), dataset ${v3.meta.dataset_version} of ${v3.meta.generated_at}, ${v3.entries.length} entries, ${v3.readings.length} reading providers`,
  );

  const checksums = collectExamplesChecksums(v3.examples_sha256, {
    provimux: resolve(args["provimux-repo"]),
    piProvimux: resolve(args["pi-provimux"]),
    piCacheKeeper: resolve(args["pi-cache-keeper"]),
  });

  const dataset = datasetFromV3(v3);
  const keyModels: Record<string, string[]> = {};
  for (const [provider, account] of Object.entries(SCRATCH_ACCOUNTS)) {
    if (account.key) {
      keyModels[provider] = v3.entries.filter((one) => one.provider === provider).map((one) => one.model).sort();
    }
  }

  const gateway: GatewayAnswers | null = args["gateway-answers"]
    ? loadGatewayAnswers(resolve(args["gateway-answers"]))
    : args.provimux
      ? await readScratchGateway(resolve(args.provimux), log, { port: args.port ? Number(args.port) : undefined, keyModels })
      : null;

  saveV3Answers(join(out, "providers.dev"), v3);
  if (gateway) writeFileSync(join(out, "provimux-entries.json"), `${JSON.stringify(gateway)}\n`);

  const allRoutes = routesOf(dataset, v3.piModels);
  const routes = args.only ? routesOf(dataset, v3.piModels, args.only) : allRoutes;
  log(`${routes.length} routes, ${routes.reduce((sum, one) => sum + one.cases.length, 0)} cases`);

  let clients: JobResult = {};
  if (!headerOnly) {
    const scratch = mkdtempSync(join(tmpdir(), "check-clients-pi-"));
    mkdirSync(join(scratch, "home"));
    mkdirSync(join(scratch, "agent"));
    const job: Job = {
      answersDir: join(out, "providers.dev"),
      piProvimux: resolve(args["pi-provimux"]),
      piCacheKeeper: resolve(args["pi-cache-keeper"]),
      routes,
      out: join(scratch, "result.json"),
    };
    writeFileSync(join(scratch, "job.json"), JSON.stringify(job));
    const run = spawnSync(process.execPath, ["--no-warnings", join(ROOT, "scripts", "lib", "clients-check", "client-runner.ts"), join(scratch, "job.json")], {
      env: { PATH: process.env.PATH ?? "", HOME: join(scratch, "home"), PI_CODING_AGENT_DIR: join(scratch, "agent"), TMPDIR: scratch },
      stdio: ["ignore", "inherit", "inherit"],
      maxBuffer: 1 << 30,
    });
    if (run.status !== 0) throw new Error(`the clients' process failed (${run.status ?? run.signal})`);
    clients = JSON.parse(readFileSync(job.out, "utf8")) as JobResult;
    rmSync(scratch, { recursive: true, force: true });
  }

  const addsNull = gateway?.entries_answer ? addsNullRows(gateway.entries_answer) : null;
  const provimuxLabel = gateway?.gateway.commit
    ? `${gateway.gateway.version ?? ""} ${gateway.gateway.commit}`.trim()
    : args["gateway-answers"]
      ? `saved answer ${args["gateway-answers"]}`
      : head(args["provimux-repo"]);

  const report: Report = {
    header: {
      api_version: v3.api_version,
      contract_version: v3.meta.contract_version,
      dataset_version: v3.meta.dataset_version,
      generated_at: v3.meta.generated_at,
      provimux: provimuxLabel,
      contract: gateway?.entries_answer?.contract ?? null,
      pi_provimux: head(args["pi-provimux"]),
      pi_cache_keeper: head(args["pi-cache-keeper"]),
      examples_sha256: checksums,
      adds_null: addsNull,
      run_at: new Date().toISOString(),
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
      ...(headerOnly
        ? ["Ran with --header-only: verified /api/v3/* metadata, client examples.json checksums, route inventory, and any supplied gateway answer without spawning Pi extensions."]
        : [
            "pi-provimux is read through its registeredValues and pi-cache-keeper through its shownValues (the seam), the functions each extension reads its values through.",
            "A client's 0 agrees with unknown and with 0: Pi needs a number and writes 0 where it has none. Kinds of input are compared as sets, on text and image only; levels are compared as sets.",
          ]),
      `Provimux names: "${NO_EXPECTED}" and "${NOT_LISTED}" are listed without failing the run; "not held" fails.`,
    ],
  };

  const piByRef = derivePiPairs(v3.readings, v3.meta.directory.pi_routes);
  const byRef = new Map<string, ScopedReading>();
  const piMap = new Map<string, ScopedReading[]>();
  for (const provider of v3.readings) {
    for (const reading of provider.readings) {
      const ref = `${provider.provider}/${reading.model}`;
      const scoped: ScopedReading = { provider: provider.provider, reading };
      if (!reading.listing_only) byRef.set(ref, scoped);
      for (const pair of piByRef.get(ref) ?? []) {
        const key = `${pair.provider}\0${pair.sign_in}\0${pair.model}`;
        const list = piMap.get(key) ?? [];
        list.push(scoped);
        piMap.set(key, list);
      }
    }
  }

  const casesOf = new Map<string, number>();
  const add = (difference: Difference) => {
    report.differences.push(difference);
    report.counts[difference.column][difference.group][difference.kind] += 1;
    if (FAILING.has(difference.kind)) (report.table[difference.group].columns[difference.column] as number) += 1;
  };
  const compare = (column: Exclude<Column, "provimux">, checked: CheckedRoute, label: string, expected: Record<ValueField, Cell>, got: ColumnValues) => {
    for (const field of FIELDS) {
      if (!Object.hasOwn(got.values, field)) continue;
      const cell = expected[field];
      const want = field === "input_kinds" && Array.isArray(cell) ? cell.filter((kind) => PI_INPUT_KINDS.has(kind)) : cell;
      const have = got.values[field as Field] ?? null;
      const kind = differenceOf(want, have, ZERO_IS_UNKNOWN.has(field));
      if (kind) add({ kind, column, group: checked.group, route: checked.id, case: label, field, expected: want, got: have });
    }
  };

  for (const checked of routes) {
    report.table[checked.group].routes += 1;
    report.table[checked.group].cases += checked.cases.length;
    casesOf.set(`${checked.group} ${checked.id}`, checked.cases.length);
    if (!headerOnly) {
      for (const { label, situation } of checked.cases) {
        const expected = expectedFromV3(byRef, piMap, v3.meta.generated_at, checked.route, situation);
        const client = clients[checked.id]?.[label];
        if (READS.pi_provimux.has(checked.group) && client?.pi_provimux) compare("pi_provimux", checked, label, expected, client.pi_provimux);
        if (READS.pi_cache_keeper.has(checked.group) && client?.pi_cache_keeper) compare("pi_cache_keeper", checked, label, expected, client.pi_cache_keeper);
      }
    }
    const ref = READS.provimux.has(checked.group) ? provimuxEntryOf(checked.route) : null;
    if (ref && gateway?.entries_answer) {
      const rows = contract2Rows(dataset, gateway.entries_answer, ref);
      const account = SCRATCH_ACCOUNTS[splitRef(ref)?.provider ?? ""];
      if (rows.length === 0) {
        add({ kind: account?.vendorList ? NOT_LISTED : "not held", column: "provimux", group: checked.group, route: checked.id, case: "every case", field: null, expected: null, got: null });
      }
      for (const one of contract2Differences(dataset, ref, rows, account?.choice === true)) {
        add({ ...one, column: "provimux", group: checked.group, route: checked.id });
      }
    }
  }
  if (gateway && !gateway.entries_answer) {
    report.notes.push("Provimux names: the gateway did not answer /v1/models?include=entries, so the column is empty.");
  }

  const text = reportText(report, casesOf);
  writeFileSync(join(out, "report.txt"), text);
  writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (args.json) writeFileSync(resolve(args.json), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${text.split("\n").slice(0, 60).join("\n")}\n`);
  log(`\nThe report: ${join(out, "report.txt")} (and report.json); the v3 answers it read: ${join(out, "providers.dev")}.`);
  const checksumMismatch = [checksums.provimux, checksums.pi_provimux, checksums.pi_cache_keeper].some((sha) => sha !== null && sha !== checksums.site);
  return report.differences.some((one) => FAILING.has(one.kind)) || checksumMismatch ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    log(`check:clients: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  },
);
