// npm run check:clients: the consistency check of docs/design/clients-read-as-is.md, section 6. For every model and
// route in scope, logins as much as keys, it puts what providers.dev publishes (read by the reference reader,
// src/core/reading.ts) beside what a scratch Provimux holds (its figures, contract 1) and names (the entries it expects
// and what it adds, contract 2), what pi-provimux would register in Pi and what pi-cache-keeper would show, and
// reports every difference. It sends no model request, reads no credential and never touches ~/.pi. It is not part of
// `npm run check` nor of Publish: it needs the other repositories and a gateway.
//
//   npm run check:clients -- --provimux <binary> [--port <port>] [--provimux-repo <dir>] [--pi-provimux <dir>]
//                            [--pi-cache-keeper <dir>] [--out <dir>] [--dataset <dir>] [--figures <file>]
//                            [--json <file>] [--only <provider or ref>]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { read, splitRef } from "../src/core/reading.ts";
import { fetchAnswers, loadAnswers, metaOf, saveAnswers, type Answers } from "./lib/clients-check/answers.ts";
import { COLUMNS, differenceOf, expectedCell, FAILING, FIELDS, FROZEN, NO_EXPECTED, NOT_LISTED, PI_INPUT_KINDS, ZERO_IS_UNKNOWN, type Column, type ColumnValues, type Field, type Kind } from "./lib/clients-check/compare.ts";
import type { Job, JobResult } from "./lib/clients-check/client-runner.ts";
import { loadGatewayAnswers, readScratchGateway, SCRATCH_ACCOUNTS, type GatewayAnswers } from "./lib/clients-check/gateway.ts";
import { contract1Frozen, contract2Differences, contract2Rows, introductoryInEffect, isFrozenDifference, provimuxEntryOf, provimuxValues } from "./lib/clients-check/provimux-column.ts";
import { emptyCounts, reportText, type Difference, type NotReached, type Report } from "./lib/clients-check/report.ts";
import { GROUPS, routesOf, unreachedSubscriptions, type CheckedRoute, type Group } from "./lib/clients-check/routes.ts";

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
const log = (line: string) => process.stderr.write(`${line}\n`);

const { values: args } = parseArgs({
  options: {
    dataset: { type: "string" },
    figures: { type: "string" },
    provimux: { type: "string" },
    port: { type: "string" },
    "provimux-repo": { type: "string", default: resolve(ROOT, "..", "provimux") },
    "pi-provimux": { type: "string", default: resolve(ROOT, "..", "pi-provimux") },
    "pi-cache-keeper": { type: "string", default: resolve(ROOT, "..", "pi-cache-keeper") },
    out: { type: "string" },
    json: { type: "string" },
    only: { type: "string" },
  },
});

/** Which columns read which groups of routes. */
/** pi-cache-keeper reads a name on two accounts once its checkout exports its seam (shownValues). */
const PCK_SEAM = existsSync(join(args["pi-cache-keeper"], "shown.ts"));
const READS: Record<Column, ReadonlySet<Group>> = {
  provimux: new Set(["provimux_login", "provimux_key"]),
  provimux_c2: new Set(["provimux_login", "provimux_key"]),
  pi_provimux: new Set(["provimux_login", "provimux_key", "fallback", "no_entry"]),
  pi_cache_keeper: new Set(["pi_key", "pi_login", "provimux_login", "provimux_key", ...(PCK_SEAM ? (["fallback"] as const) : []), "no_entry"]),
};

/** The Provimux releases the checkout knows (its tags `v<x.y.z>-pmx.<n>`), for contract 1's frozen window; [] without one. */
function releaseTags(dir: string): string[] {
  try {
    return execFileSync("git", ["-C", dir, "tag", "--list", "v*-pmx.*"], { encoding: "utf8" }).split("\n").map((one) => one.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function head(dir: string): string {
  try {
    const commit = execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["-C", dir, "status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).trim() !== "";
    return dirty ? `${commit} with changes not committed` : commit;
  } catch {
    return "unknown";
  }
}

async function main(): Promise<number> {
  for (const [option, dir] of [["--pi-provimux", args["pi-provimux"]], ["--pi-cache-keeper", args["pi-cache-keeper"]]] as const) {
    if (!existsSync(join(dir, "node_modules"))) throw new Error(`${option} ${dir}: no checkout with its dependencies installed (npm ci)`);
  }
  if (!args.figures && !args.provimux) throw new Error("--provimux <binary> (a Provimux of the commit to check), or --figures <file> (a saved answer)");
  const out = resolve(args.out ?? mkdtempSync(join(tmpdir(), "check-clients-")));
  mkdirSync(out, { recursive: true });

  let answers: Answers = args.dataset ? loadAnswers(resolve(args.dataset)) : await fetchAnswers();
  log(`providers.dev: dataset ${metaOf(answers).dataset_version} of ${metaOf(answers).generated_at}, ${answers.dataset.summaries.length} entries`);
  // The keys offer the models written for them: providers.dev's entries at their provider.
  const keyModels: Record<string, string[]> = {};
  for (const [provider, account] of Object.entries(SCRATCH_ACCOUNTS)) {
    if (account.key) keyModels[provider] = (answers.dataset.summaries as Array<{ provider: string; model: string }>).filter((one) => one.provider === provider).map((one) => one.model).sort();
  }
  const gateway: GatewayAnswers = args.figures ? loadGatewayAnswers(resolve(args.figures)) : await readScratchGateway(resolve(args.provimux!), log, { port: args.port ? Number(args.port) : undefined, keyModels });
  const figures = gateway.figures_answer?.figures ?? null;
  // Nothing is compared across two datasets: providers.dev is read once more where the gateway holds another.
  // Contract 2 passes no value, so only contract 1's figures have a dataset.
  if (figures && figures.dataset_version !== metaOf(answers).dataset_version && !args.dataset) {
    log(`the gateway holds dataset ${figures.dataset_version}: providers.dev is read once more`);
    answers = await fetchAnswers();
  }
  if (figures && figures.dataset_version !== metaOf(answers).dataset_version) {
    throw new Error(`the gateway holds dataset ${figures.dataset_version} and providers.dev answered ${metaOf(answers).dataset_version}: nothing is compared across two datasets. Run again.`);
  }
  const frozen = contract1Frozen(gateway.gateway.version, releaseTags(resolve(args["provimux-repo"])), figures?.contract ?? null);
  log(`contract 1's known differences: ${frozen.frozen ? "frozen" : "not frozen"} (${frozen.why})`);
  saveAnswers(join(out, "providers.dev"), answers);
  writeFileSync(join(out, "provimux-figures.json"), `${JSON.stringify(gateway)}\n`);

  const routes = routesOf(answers.dataset, answers.piModels, args.only);
  log(`${routes.length} routes, ${routes.reduce((sum, one) => sum + one.cases.length, 0)} cases`);

  // The two client columns, in a process of their own whose HOME and Pi folder are temporary.
  const scratch = mkdtempSync(join(tmpdir(), "check-clients-pi-"));
  mkdirSync(join(scratch, "home"));
  mkdirSync(join(scratch, "agent"));
  const job: Job = { answersDir: join(out, "providers.dev"), gatewayFile: join(out, "provimux-figures.json"), piProvimux: resolve(args["pi-provimux"]), piCacheKeeper: resolve(args["pi-cache-keeper"]), routes, out: join(scratch, "result.json") };
  writeFileSync(join(scratch, "job.json"), JSON.stringify(job));
  const run = spawnSync(process.execPath, ["--no-warnings", join(ROOT, "scripts", "lib", "clients-check", "client-runner.ts"), join(scratch, "job.json")], {
    env: { PATH: process.env.PATH ?? "", HOME: join(scratch, "home"), PI_CODING_AGENT_DIR: join(scratch, "agent"), TMPDIR: scratch },
    stdio: ["ignore", "inherit", "inherit"],
    maxBuffer: 1 << 30,
  });
  if (run.status !== 0) throw new Error(`the clients' process failed (${run.status ?? run.signal})`);
  const clients = JSON.parse(readFileSync(job.out, "utf8")) as JobResult;
  rmSync(scratch, { recursive: true, force: true });

  const report: Report = {
    header: {
      dataset_version: metaOf(answers).dataset_version,
      generated_at: metaOf(answers).generated_at,
      provimux: gateway.gateway.commit ? `${gateway.gateway.version ?? ""} ${gateway.gateway.commit}`.trim() : (args.figures ? `saved figures ${args.figures}` : "unknown"),
      contract: figures?.contract ?? null,
      contract2: gateway.entries_answer?.contract ?? null,
      frozen: frozen.frozen,
      frozen_why: frozen.why,
      pi_provimux: head(args["pi-provimux"]),
      pi_cache_keeper: head(args["pi-cache-keeper"]),
      run_at: new Date().toISOString(),
    },
    table: Object.fromEntries(GROUPS.map((group) => [group, { routes: 0, cases: 0, columns: Object.fromEntries(COLUMNS.map((column) => [column, READS[column].has(group) ? 0 : null])) }])) as Report["table"],
    counts: emptyCounts(),
    unreached_subscription_entries: unreachedSubscriptions(answers.dataset, routesOf(answers.dataset, answers.piModels)),
    differences: [],
    not_reached: [],
    notes: [
      "pi-provimux is read through its registeredValues and pi-cache-keeper through its shownValues where the checkout exports them (the seam); an older checkout through adapters over what it exported then (loadMappedModels, parseFigures, firstAccountEntries, handOnFigures; factsOf, lookupsFor, findFacts, desiredOverride, accessVia, apiTwin, usableLifetime, parseGatewayFigures, lifetimeFor).",
      "A gateway model is given to pi-provimux as the scratch gateway's own catalog lists it (its model definitions: window, output limit, levels, kinds of input), with no account, so no vendor's live list; its service tiers are those the entry's control names.",
      "pi-cache-keeper on Pi's own routes: Pi's model as Pi's catalog (pi.dev/api/models) has it, with what pi-cache-keeper would write into models.json on a first run laid over it. Through Provimux: after an answer named the route's entry, as its footer shows it.",
      "A client's 0 agrees with unknown and with 0: Pi needs a number and writes 0 where it has none. Kinds of input are compared as sets, on text and image only (what Pi takes); levels are compared as sets.",
      "Provimux, contract 1: a request that names a service tier is not compared on its price (contract 1 has no price per tier). Its lifetime is rely_on_s of the profile the request asks for.",
      `Provimux, contract 1 is frozen (D8): its differences in the lifetime (rely_on_s), the billing, the prices above a prompt size and at a dated change, and the prices before an introductory price's list_from (contract 1 has no introductory price) are "${FROZEN}", listed and not failing the run, while it is served and for two Provimux releases after v8.1.8-pmx.3; then they fail again.`,
      "Provimux, contract 2: the gateway has one made-up account per provider its map names (no credential; every request it would send goes to a local sink that closes it). Each key offers exactly providers.dev's entries at its provider; a login offers the gateway's catalog. For each entry, each model the account lists under one of the entry's names (its model id, its listing row's id, aliases and variants) is compared: the entry the row names (its answers' entries, else the one it expects: R2) against the entry itself, and each value the row adds against the options of the entry's control (R5).",
      `Provimux, contract 2: "${NO_EXPECTED}" is an entry on an account where Provimux's routing leaves a choice (Antigravity, Devin, Copilot, Meta, Vertex), which states no expected entry (D2), and an entry of a request kind whose answer names no entry (type speech, audio or image: xAI's text-to-speech sends no model), before any answer: listed, not failing. An answer that names another entry there still differs. "${NOT_LISTED}": a login whose models come only from the vendor's own list (Copilot, Antigravity), which the scratch gateway never fetches, lists none: listed, not failing. "not held" (failing): any other account that lists no model under the entry's names.`,
      `Login + API fallback: Provimux has no column (its figures are per entry). pi-cache-keeper ${PCK_SEAM ? "is read there through its seam: before an answer names its entry, a name both accounts may answer is R8" : "has none through the adapters (it showed the entry an answer named, which is the login's route)"}.`,
    ],
  };
  const casesOf = new Map<string, number>();
  const notReached = new Map<string, NotReached>();
  const add = (difference: Difference) => {
    report.differences.push(difference);
    report.counts[difference.column][difference.group][difference.kind] += 1;
    if (FAILING.has(difference.kind) && difference.kind !== "not reached") (report.table[difference.group].columns[difference.column] as number) += 1;
  };
  const compare = (column: Column, checked: CheckedRoute, label: string, expected: ReturnType<typeof read>, got: ColumnValues, introductory = false) => {
    for (const field of got.notReached) {
      const key = `${column} ${checked.group} ${field}`;
      const held = notReached.get(key) ?? { column, group: checked.group, field, cases: 0 };
      held.cases += 1;
      notReached.set(key, held);
      report.counts[column][checked.group]["not reached"] += 1;
    }
    for (const field of FIELDS) {
      if (!Object.hasOwn(got.values, field)) continue;
      const client = column !== "provimux";
      const cell = expectedCell(expected, field);
      // A client of Pi holds text and images only: the other kinds of input are not its to show.
      const want = client && field === "input_kinds" && Array.isArray(cell) ? cell.filter((kind) => PI_INPUT_KINDS.has(kind)) : cell;
      const have = got.values[field as Field] ?? null;
      const found: Kind | undefined = differenceOf(want, have, client && ZERO_IS_UNKNOWN.has(field));
      const kind = found && column === "provimux" && frozen.frozen && isFrozenDifference(field, label, introductory) ? FROZEN : found;
      if (kind) add({ kind, column, group: checked.group, route: checked.id, case: label, field, expected: want, got: have });
    }
  };

  for (const checked of routes) {
    report.table[checked.group].routes += 1;
    report.table[checked.group].cases += checked.cases.length;
    casesOf.set(`${checked.group} ${checked.id}`, checked.cases.length);
    let notHeld = false;
    const ref = READS.provimux.has(checked.group) ? provimuxEntryOf(checked.route) : null;
    for (const { label, situation } of checked.cases) {
      const expected = read(answers.dataset, checked.route, situation);
      if (ref) {
        const got = figures ? provimuxValues(answers.dataset, figures, checked.route, situation) : "not held";
        if (got === "not held") notHeld = true;
        else compare("provimux", checked, label, expected, got, introductoryInEffect(answers.dataset, expected.entries, situation.at));
      }
      const client = clients[checked.id]?.[label];
      if (READS.pi_provimux.has(checked.group) && client?.pi_provimux) compare("pi_provimux", checked, label, expected, client.pi_provimux);
      if (READS.pi_cache_keeper.has(checked.group) && client?.pi_cache_keeper) compare("pi_cache_keeper", checked, label, expected, client.pi_cache_keeper);
    }
    if (notHeld) add({ kind: "not held", column: "provimux", group: checked.group, route: checked.id, case: "every case", field: null, expected: null, got: null });
    // Contract 2: identity, the same in every case.
    if (ref && READS.provimux_c2.has(checked.group) && gateway.entries_answer) {
      const rows = contract2Rows(answers.dataset, gateway.entries_answer, ref);
      const account = SCRATCH_ACCOUNTS[splitRef(ref)?.provider ?? ""];
      if (rows.length === 0) add({ kind: account?.vendorList ? NOT_LISTED : "not held", column: "provimux_c2", group: checked.group, route: checked.id, case: "every case", field: null, expected: null, got: null });
      for (const one of contract2Differences(answers.dataset, ref, rows, account?.choice === true)) add({ ...one, column: "provimux_c2", group: checked.group, route: checked.id });
    }
  }
  if (!gateway.entries_answer) report.notes.push("Provimux, contract 2: the gateway does not answer /v1/models?include=entries, so the column is empty.");
  if (!figures) report.notes.push("Provimux, contract 1: the gateway serves it no more (404), so every route of the column is not held: remove the column.");
  report.not_reached = [...notReached.values()];

  const text = reportText(report, casesOf);
  writeFileSync(join(out, "report.txt"), text);
  writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (args.json) writeFileSync(resolve(args.json), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(text.split("\n").slice(0, 60).join("\n"));
  log(`\nThe report: ${join(out, "report.txt")} (and report.json); the answers it read: ${join(out, "providers.dev")} and ${join(out, "provimux-figures.json")}, for --dataset and --figures.`);
  return report.differences.some((one) => FAILING.has(one.kind)) || report.not_reached.length > 0 ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    log(`check:clients: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  },
);
