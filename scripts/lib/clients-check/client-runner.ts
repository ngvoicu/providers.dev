// The two client columns, run in a process of their own (scripts/check-clients.ts starts it): the code of
// pi-provimux and pi-cache-keeper, imported from their checkouts and called in Node, with Pi not started.
//
// Isolation: HOME and Pi's folder (PI_CODING_AGENT_DIR) are a temporary folder the parent made, so ~/.pi is neither
// read nor written; fetch refuses every request, so none leaves this process.
//
// Each extension is read through its seam (docs/design/clients-read-as-is.md, section 6): pi-provimux's
// registeredValues and pi-cache-keeper's shownValues, the functions the extensions themselves read their values
// through. A checkout without its seam is refused.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Dataset, Route, Situation, Values } from "../../../packages/reading/src/index.ts";
import type { ColumnValues } from "./compare.ts";
import type { CheckedRoute } from "./routes.ts";
import { loadAnswers } from "./answers.ts";
import type TypeScript from "typescript";

export interface Job {
  answersDir: string;
  piProvimux: string;
  piCacheKeeper: string;
  routes: CheckedRoute[];
  out: string;
}

/** Per route id, per case label: each column's values, or null where the column does not apply to the route. */
export type JobResult = Record<string, Record<string, { pi_provimux: ColumnValues | null; pi_cache_keeper: ColumnValues | null }>>;

/** The seams: what each extension gives for a route in a situation. */
export const SEAMS = { piProvimux: ["extensions/registered.ts", "registeredValues"], piCacheKeeper: ["shown.ts", "shownValues"] } as const;

type Seam = (data: Dataset, route: Route, situation: Situation) => Partial<Values>;

async function seamOf(dir: string, [file, name]: readonly [string, string]): Promise<Seam> {
  const module = (await import(pathToFileURL(join(dir, file)).href)) as Record<string, unknown>;
  if (typeof module[name] !== "function") throw new Error(`${join(dir, file)} exports no ${name}: a checkout without its seam is not checked`);
  return module[name] as Seam;
}

/** A client's values, cut to the fields the check compares for its column. */
function cellsOf(values: Partial<Values>, fields: ReadonlyArray<"access" | "window" | "max_output" | "lifetime_s" | "long_retention" | "reasoning_levels" | "input_kinds">): ColumnValues {
  const cells: ColumnValues["values"] = {
    "price.input": values.price?.input ?? null,
    "price.output": values.price?.output ?? null,
    "price.cache_read": values.price?.cache_read ?? null,
    "price.cache_write": values.price?.cache_write ?? null,
  };
  for (const field of fields) cells[field] = field === "long_retention" ? (values.long_retention?.value ?? null) : (values[field] ?? null);
  return { values: cells };
}

async function main(): Promise<void> {
  const jobFile = process.argv[2];
  if (!jobFile) throw new Error("usage: client-runner.ts <job.json>");
  const job = JSON.parse(readFileSync(jobFile, "utf8")) as Job;
  const data = loadAnswers(job.answersDir).dataset;

  // The extensions are TypeScript with syntax Node does not strip (parameter properties): compiled as they load.
  const ts = createRequire(join(fileURLToPath(import.meta.url), "../../../../package.json"))("typescript") as Pick<typeof TypeScript, "transpileModule" | "ModuleKind" | "ScriptTarget">;
  const roots = [job.piProvimux, job.piCacheKeeper].map((dir) => `${dir.replace(/\/+$/, "")}/`);
  registerHooks({
    load(url, context, next) {
      if (url.startsWith("file:") && url.endsWith(".ts")) {
        const path = fileURLToPath(url);
        if (roots.some((root) => path.startsWith(root)) && !path.includes("/node_modules/")) {
          const source = ts.transpileModule(readFileSync(path, "utf8").toString(), { fileName: path, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
          return { format: "module", source, shortCircuit: true };
        }
      }
      return next(url, context);
    },
  });
  globalThis.fetch = (async (input: string | URL | Request) => {
    throw new Error(`check:clients: no request leaves the clients' process (${input instanceof Request ? input.url : String(input)})`);
  }) as typeof fetch;

  const registeredValues = await seamOf(job.piProvimux, SEAMS.piProvimux);
  const shownValues = await seamOf(job.piCacheKeeper, SEAMS.piCacheKeeper);
  const result: JobResult = {};
  for (const { id, route, cases } of job.routes) {
    const held: JobResult[string] = {};
    for (const { label, situation } of cases) {
      held[label] = {
        // What it registers in Pi for a gateway's model.
        pi_provimux: route.kind === "provimux" ? cellsOf(registeredValues(data, route, situation), ["window", "max_output", "reasoning_levels", "input_kinds"]) : null,
        // What its footer shows, its keep-warm acts on and its compaction counts with.
        pi_cache_keeper: cellsOf(shownValues(data, route, situation), ["access", "window", "max_output", "lifetime_s", "long_retention"]),
      };
    }
    result[id] = held;
  }
  writeFileSync(job.out, JSON.stringify(result));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
