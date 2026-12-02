// npm run check:clients: the consistency check of docs/design/clients-read-as-is.md, section 6. For every model and
// route in scope, logins as much as keys, it puts what providers.dev publishes (its readings, read by the API guide's
// five steps, src/core/reading.ts) beside what a scratch Provimux names (the entries it expects and
// what it adds, contract 2), what pi-provimux would register in Pi and what pi-cache-keeper would show, and reports
// every difference. It sends no model request, reads no credential and never touches ~/.pi. It is not part of
// `npm run check` nor of Publish: it needs the other repositories and a gateway.
//
//   npm run check:clients -- --provimux <binary> [--port <port>] [--pi-provimux <dir>] [--pi-cache-keeper <dir>]
//                            [--out <dir>] [--dataset <dir>] [--gateway-answers <file>] [--json <file>]
//                            [--only <provider or ref>]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { heldOf, readFromReadings, splitRef, type Values } from "../src/core/reading.ts";
import { fetchAnswers, fetchReadings, loadAnswers, loadReadings, metaOf, saveAnswers, saveReadings, type Answers } from "./lib/clients-check/answers.ts";
import { COLUMNS, differenceOf, expectedCell, FAILING, FIELDS, NO_EXPECTED, NOT_LISTED, PI_INPUT_KINDS, ZERO_IS_UNKNOWN, type Column, type ColumnValues, type Field } from "./lib/clients-check/compare.ts";
import { SEAMS, type Job, type JobResult } from "./lib/clients-check/client-runner.ts";
import { loadGatewayAnswers, readScratchGateway, SCRATCH_ACCOUNTS, type GatewayAnswers } from "./lib/clients-check/gateway.ts";
import { contract2Differences, contract2Rows, provimuxEntryOf } from "./lib/clients-check/provimux-names.ts";
import { emptyCounts, reportText, type Difference, type Report } from "./lib/clients-check/report.ts";
import { GROUPS, routesOf, unreachedSubscriptions, type CheckedRoute, type Group } from "./lib/clients-check/routes.ts";

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
const log = (line: string) => process.stderr.write(`${line}\n`);

const { values: args } = parseArgs({
  options: {
    dataset: { type: "string" },
    "gateway-answers": { type: "string" },
    provimux: { type: "string" },
    port: { type: "string" },
    "pi-provimux": { type: "string", default: resolve(ROOT, "..", "pi-provimux") },
    "pi-cache-keeper": { type: "string", default: resolve(ROOT, "..", "pi-cache-keeper") },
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
  try {
    const commit = execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["-C", dir, "status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).trim() !== "";
    return dirty ? `${commit} with changes not committed` : commit;
  } catch {
    return "unknown";
  }
}

async function main(): Promise<number> {
  for (const [option, dir, [file]] of [["--pi-provimux", args["pi-provimux"], SEAMS.piProvimux], ["--pi-cache-keeper", args["pi-cache-keeper"], SEAMS.piCacheKeeper]] as const) {
    if (!existsSync(join(dir, "node_modules"))) throw new Error(`${option} ${dir}: no checkout with its dependencies installed (npm ci)`);
    if (!existsSync(join(dir, file))) throw new Error(`${option} ${dir}: no ${file}, so no seam: a checkout without its seam is not checked`);
  }
  if (!args["gateway-answers"] && !args.provimux) throw new Error("--provimux <binary> (a Provimux of the commit to check), or --gateway-answers <file> (a saved answer)");
  const out = resolve(args.out ?? mkdtempSync(join(tmpdir(), "check-clients-")));
  mkdirSync(out, { recursive: true });

  const answers: Answers = args.dataset ? loadAnswers(resolve(args.dataset)) : await fetchAnswers();
  log(`providers.dev: dataset ${metaOf(answers).dataset_version} of ${metaOf(answers).generated_at}, ${answers.dataset.summaries.length} entries`);
  // The expected values: the readings, as served, or as saved beside the answers (made from them where none were saved).
  const { readings, made } = args.dataset ? loadReadings(resolve(args.dataset), answers) : { ...(await fetchReadings(metaOf(answers))), made: false };
  log(`readings: ${readings.length} providers, ${made ? "made here from the saved answers, which hold none" : args.dataset ? "as saved" : "as served"}`);
  const held = heldOf(metaOf(answers).generated_at, readings, answers.dataset.pi_providers);
  // The keys offer the models written for them: providers.dev's entries at their provider.
  const keyModels: Record<string, string[]> = {};
  for (const [provider, account] of Object.entries(SCRATCH_ACCOUNTS)) {
    if (account.key) keyModels[provider] = (answers.dataset.summaries as Array<{ provider: string; model: string }>).filter((one) => one.provider === provider).map((one) => one.model).sort();
  }
  const gateway: GatewayAnswers = args["gateway-answers"] ? loadGatewayAnswers(resolve(args["gateway-answers"])) : await readScratchGateway(resolve(args.provimux!), log, { port: args.port ? Number(args.port) : undefined, keyModels });
  saveAnswers(join(out, "providers.dev"), answers);
  saveReadings(join(out, "providers.dev"), readings);
  writeFileSync(join(out, "provimux-entries.json"), `${JSON.stringify(gateway)}\n`);

  const routes = routesOf(answers.dataset, answers.piModels, args.only);
  log(`${routes.length} routes, ${routes.reduce((sum, one) => sum + one.cases.length, 0)} cases`);

  // The two client columns, in a process of their own whose HOME and Pi folder are temporary.
  const scratch = mkdtempSync(join(tmpdir(), "check-clients-pi-"));
  mkdirSync(join(scratch, "home"));
  mkdirSync(join(scratch, "agent"));
  const job: Job = { answersDir: join(out, "providers.dev"), piProvimux: resolve(args["pi-provimux"]), piCacheKeeper: resolve(args["pi-cache-keeper"]), routes, out: join(scratch, "result.json") };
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
      provimux: gateway.gateway.commit ? `${gateway.gateway.version ?? ""} ${gateway.gateway.commit}`.trim() : (args["gateway-answers"] ? `saved answer ${args["gateway-answers"]}` : "unknown"),
      contract: gateway.entries_answer?.contract ?? null,
      pi_provimux: head(args["pi-provimux"]),
      pi_cache_keeper: head(args["pi-cache-keeper"]),
      run_at: new Date().toISOString(),
    },
    table: Object.fromEntries(GROUPS.map((group) => [group, { routes: 0, cases: 0, columns: Object.fromEntries(COLUMNS.map((column) => [column, READS[column].has(group) ? 0 : null])) }])) as Report["table"],
    counts: emptyCounts(),
    unreached_subscription_entries: unreachedSubscriptions(answers.dataset, routesOf(answers.dataset, answers.piModels)),
    differences: [],
    notes: [
      "providers.dev's values are its readings (/api/v1/readings/{provider}), read by the API guide's five steps (src/core/reading.ts).",
      "pi-provimux is read through its registeredValues and pi-cache-keeper through its shownValues (the seam), the functions each extension reads its values through. A checkout without its seam is not checked.",
      "A client's 0 agrees with unknown and with 0: Pi needs a number and writes 0 where it has none. Kinds of input are compared as sets, on text and image only (what Pi takes); levels are compared as sets.",
      "Provimux names, contract 2: the gateway has one made-up account per provider its map names (no credential; every request it would send goes to a local sink that closes it). Each key offers exactly providers.dev's entries at its provider; a login offers the gateway's catalog. For each entry, each model the account lists under one of the entry's names (its model id, its listing row's id, aliases and variants) is compared: the entry the row names (its answers' entries, else the one it expects: R2) against the entry itself, and each value the row adds against the options of the entry's control (R5).",
      `Provimux names, contract 2: "${NO_EXPECTED}" is an entry on an account where Provimux's routing leaves a choice (Antigravity, Devin, Copilot, Meta, Vertex), which states no expected entry (D2), and an entry of a request kind whose answer names no entry (type speech, audio or image: xAI's text-to-speech sends no model), before any answer: listed, not failing. An answer that names another entry there still differs. "${NOT_LISTED}": a login whose models come only from the vendor's own list (Copilot, Antigravity), which the scratch gateway never fetches, lists none: listed, not failing. "not held" (failing): any other account that lists no model under the entry's names.`,
      "Login + API fallback: the Provimux column reads one account per entry, so it has none there. Before an answer names its entry, a name both accounts may answer is R8.",
    ],
  };
  const casesOf = new Map<string, number>();
  const add = (difference: Difference) => {
    report.differences.push(difference);
    report.counts[difference.column][difference.group][difference.kind] += 1;
    if (FAILING.has(difference.kind)) (report.table[difference.group].columns[difference.column] as number) += 1;
  };
  /** A client of Pi against the reader, field by field. */
  const compare = (column: Exclude<Column, "provimux">, checked: CheckedRoute, label: string, expected: Values, got: ColumnValues) => {
    for (const field of FIELDS) {
      if (!Object.hasOwn(got.values, field)) continue;
      const cell = expectedCell(expected, field);
      // A client of Pi holds text and images only: the other kinds of input are not its to show.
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
    for (const { label, situation } of checked.cases) {
      const expected = readFromReadings(held, checked.route, situation);
      const client = clients[checked.id]?.[label];
      if (READS.pi_provimux.has(checked.group) && client?.pi_provimux) compare("pi_provimux", checked, label, expected, client.pi_provimux);
      if (READS.pi_cache_keeper.has(checked.group) && client?.pi_cache_keeper) compare("pi_cache_keeper", checked, label, expected, client.pi_cache_keeper);
    }
    // What Provimux names: identity, the same in every case.
    const ref = READS.provimux.has(checked.group) ? provimuxEntryOf(checked.route) : null;
    if (ref && gateway.entries_answer) {
      const rows = contract2Rows(answers.dataset, gateway.entries_answer, ref);
      const account = SCRATCH_ACCOUNTS[splitRef(ref)?.provider ?? ""];
      if (rows.length === 0) add({ kind: account?.vendorList ? NOT_LISTED : "not held", column: "provimux", group: checked.group, route: checked.id, case: "every case", field: null, expected: null, got: null });
      for (const one of contract2Differences(answers.dataset, ref, rows, account?.choice === true)) add({ ...one, column: "provimux", group: checked.group, route: checked.id });
    }
  }
  if (!gateway.entries_answer) report.notes.push("Provimux names, contract 2: the gateway does not answer /v1/models?include=entries, so the column is empty.");

  const text = reportText(report, casesOf);
  writeFileSync(join(out, "report.txt"), text);
  writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (args.json) writeFileSync(resolve(args.json), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(text.split("\n").slice(0, 60).join("\n"));
  log(`\nThe report: ${join(out, "report.txt")} (and report.json); the answers it read: ${join(out, "providers.dev")} and ${join(out, "provimux-entries.json")}, for --dataset and --gateway-answers.`);
  return report.differences.some((one) => FAILING.has(one.kind)) ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    log(`check:clients: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  },
);
