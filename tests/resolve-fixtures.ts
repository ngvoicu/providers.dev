import type { ResolveInput } from "../src/core/resolve.ts";
import { COUNTING_RULES, observedRun } from "./helpers.ts";
import type { AccessRules, Evidence, ObservedFile, OverrideFile, UpstreamCatalog } from "../src/core/schema.ts";


/** The publication time a summary is made at (generated_at); nothing in these tests has a price that changes by date. */
export const PUBLISHED = "2026-11-14T00:00:00Z";

export const evidence: Evidence[] = [{ kind: "documented", url: "https://example.com/docs", date: "2026-11-01" }];

const access: AccessRules = {
  default: "api",
  default_basis: "default",
  patterns: [{ match: "-coding-plan$", access: "subscription", basis: "by name" }],
  providers: {},
};

export function upstream(): UpstreamCatalog {
  return {
    lab: {
      id: "lab",
      name: "Lab",
      models: {
        "model-a": {
          id: "model-a",
          name: "Model A",
          family: "a",
          limit: { context: 200000, output: 64000 },
          capabilities: { temperature: true },
        },
        "model-b": { id: "model-b", name: "Model B", limit: { context: 100000, output: 8000 } },
      },
    },
    "lab-coding-plan": { id: "lab-coding-plan", name: "Lab plan", models: { "model-a": { id: "model-a", name: "Model A" } } },
  };
}

export function input(overrides: OverrideFile[] = [], more: Partial<ResolveInput> = {}): ResolveInput {
  return { upstream: upstream(), additions: [], overrides, access, routes: {}, ...more };
}

/** A run as the tests write it; `observedRun` adds what groundtruth's counting rules give it. */
export const RUN_1 = {
  id: "run-1",
  route: "lab-api",
  client: "direct",
  model: "model-a",
  models_dev: "lab/model-a",
  date: "2026-11-05",
  source: "results/run-1.json",
  checks: [{ age_s: 300, warm: 3, total: 3 }],
  last_warm_s: 300,
  first_all_cold_s: null,
  latest: true,
};
export const observed: ObservedFile = {
  schema: 1,
  repository: "https://github.com/example/probe",
  routes: { "lab-api": "Lab API key", "lab-login": "Lab login" },
  clients: { direct: "plain requests", "tool-x": "internal tool" },
  counting_rules: COUNTING_RULES,
  cache: [
    RUN_1,
    { id: "old", route: "lab-api", client: "direct", model: "model-a", models_dev: "lab/model-a", date: "2026-10-01", source: "results/old.json" },
    { id: "run-2", route: "lab-login", client: "direct", model: "a", base_model: "lab/model-a", date: "2026-11-06", source: "results/run-2.json", latest: true },
    { id: "run-3", route: "nowhere", client: "direct", model: "x", date: "2026-11-06", source: "results/run-3.json", latest: true },
  ].map(observedRun),
  limits: [],
  known: [],
};
export const login = { id: "lab-login", name: "Lab login", access: "subscription" as const, access_basis: "a login", evidence, models: [] };
export const routes = { "lab-api": { provider: "lab" }, "lab-login": { provider: "lab-login" } };
export const directLabel = { clients: { direct: { id: "direct", label: "Straight to the provider", kind: "direct" as const } }, omit_note_parts_mentioning: [] };
