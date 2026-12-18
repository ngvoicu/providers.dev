import { describe, expect, it } from "vitest";
import { summarize } from "../src/core/entries.ts";
import { listsPrice, resolve } from "../src/core/resolve.ts";
import { ext, providerExt, type AuthoredProvider, type Evidence, type ObservedFile, type UpstreamCatalog } from "../src/core/schema.ts";
import { COUNTING_RULES, observedRun } from "./helpers.ts";
import { PUBLISHED, evidence, input, upstream } from "./resolve-fixtures.ts";

describe("resolve: access and additions", () => {
  it("classifies access by name, pattern, then default, and never calls a default reviewed", () => {
    const { catalog } = resolve(input());
    expect(providerExt(catalog.lab!)).toMatchObject({ origin: "upstream", access: "api", access_reviewed: false });
    expect(providerExt(catalog["lab-coding-plan"]!)).toMatchObject({ access: "subscription", access_reviewed: false });
    expect(ext(catalog["lab-coding-plan"]!.models["model-a"]!).access).toBe("subscription");
  });

  it("adds a provider and inherits identity only", () => {
    const { catalog } = resolve(
      input([], {
        additions: [
          {
            id: "lab-login",
            name: "Lab login",
            access: "subscription",
            access_basis: "a login",
            evidence,
            // Evaluated on the login: an entry on a subscription needs that, or the vendor's list and price.
            models: [{ id: "a", inherits: "lab/model-a", evidence: [{ ...evidence[0]!, kind: "measured" as const }] }],
          },
        ],
      }),
    );
    const model = catalog["lab-login"]!.models.a!;
    expect(model).toMatchObject({ id: "a", name: "Model A", family: "a", canonical_id: "lab/model-a" });
    expect(model.limit).toBeUndefined();
    expect(model.capabilities).toBeUndefined();
    expect(ext(model)).toMatchObject({ origin: "added", access: "subscription", inherited: { from: "lab/model-a" }, verified: "2026-11-01" });
  });

  it("gives an added subscription entry the API list price, marked as inherited", () => {
    const cost = { text: { input: { price: 4, cache: { read: 0.4 } }, output: { price: 20 } } };
    const priced = upstream();
    priced.lab!.models["model-a"]!.cost = cost;
    priced["lab-coding-plan"]!.models["model-a"]!.cost = { text: { input: { price: 0 }, output: { price: 0 } } };
    // Each evaluated on the login: an entry on a subscription needs that, or the vendor's list and price.
    const measured = [{ ...evidence[0]!, kind: "measured" as const }];
    const login = (accessMethod: "subscription" | "api", models: AuthoredProvider["models"]): AuthoredProvider => ({
      id: `lab-${accessMethod}`,
      name: "Lab other",
      access: accessMethod,
      access_basis: "stated",
      evidence,
      models,
    });
    const { catalog } = resolve(
      input(
        // A correction to the API price is carried too: the price is taken after the overrides.
        [{ provider: "lab", rules: [{ models: ["model-a"], set: { cost: { text: { output: { price: 25 } } } }, reason: "price list", evidence }] }],
        {
          upstream: priced,
          additions: [
            login("subscription", [
              { id: "a", inherits: "lab/model-a", evidence: measured },
              { id: "own", inherits: "lab/model-a", fields: { cost: { text: { input: { price: 1 }, output: { price: 2 } } } }, evidence: measured },
              { id: "from-plan", inherits: "lab-coding-plan/model-a", evidence: measured },
              { id: "unpriced", inherits: "lab/model-b", evidence: measured },
              { id: "alone", evidence: measured },
            ]),
            login("api", [{ id: "a", inherits: "lab/model-a", evidence }]),
          ],
        },
      ),
    );
    const models = catalog["lab-subscription"]!.models;
    expect(models.a!.cost).toEqual({ text: { input: { price: 4, cache: { read: 0.4 } }, output: { price: 25 } } });
    expect(ext(models.a!).inherited?.fields).toContain("cost");
    expect(summarize("lab-subscription", models.a!, 0, PUBLISHED)).toMatchObject({ price_in: 4, price_out: 25, price_from: "lab/model-a", access: "subscription" });
    // A price of its own is kept and is not marked.
    expect(models.own!.cost).toEqual({ text: { input: { price: 1 }, output: { price: 2 } } });
    expect(summarize("lab-subscription", models.own!, 0, PUBLISHED).price_from).toBeNull();
    // Nothing is taken from another plan, from an entry without a price, or without a named entry.
    for (const id of ["from-plan", "unpriced", "alone"]) {
      expect(models[id]!.cost).toBeUndefined();
      expect(ext(models[id]!).inherited?.fields ?? []).not.toContain("cost");
    }
    // An API entry we add has a price of its own to find: it does not take the lab's.
    expect(catalog["lab-api"]!.models.a!.cost).toBeUndefined();
    // The entries it was taken from are untouched.
    expect(ext(catalog.lab!.models["model-a"]!).inherited).toBeNull();
    expect(catalog["lab-coding-plan"]!.models["model-a"]!.cost).toBeUndefined();
  });

  it("publishes the same API list cost and reference pricing on an imported plan entry", () => {
    const priced = upstream();
    priced.lab!.models["model-a"] = { ...priced.lab!.models["model-a"]!, canonical_id: "lab/model-a", cost: { text: { input: { price: 4, overrides: [{ when: { context: { gt: 200000 } }, price: 8 }] }, output: { price: 20 } } } };
    // A dated copy of the same model comes first by id; the entry with the canonical id itself is the reference.
    priced.lab!.models["model-a-0101"] = { id: "model-a-0101", name: "Model A 0101", canonical_id: "lab/model-a", cost: { text: { input: { price: 9 }, output: { price: 9 } } } };
    const zero = { text: { input: { price: 0 }, output: { price: 0 } } };
    priced["lab-coding-plan"]!.models = {
      "model-a": { id: "model-a", name: "Model A", canonical_id: "lab/model-a", cost: zero },
      listed: { id: "listed", name: "Listed", canonical_id: "elsewhere/model-x", cost: { text: { input: { price: 0.2 }, output: { price: 1.2 } } } },
      free: { id: "free", name: "Free", cost: zero },
    };
    const { catalog } = resolve(input([], { upstream: priced }));
    const plan = catalog["lab-coding-plan"]!.models;
    // The cost field carries the same rates as the reference record, including the conditional rates.
    expect(plan["model-a"]!.cost).toEqual(priced.lab!.models["model-a"]!.cost);
    expect(priced["lab-coding-plan"]!.models["model-a"]!.cost).toEqual(zero);
    expect(ext(plan["model-a"]!).inherited).toBeNull();
    expect(ext(plan["model-a"]!).pricing).toMatchObject({ billing: "reference", reference_ref: "lab/model-a", rule_order: "listed" });
    expect(summarize("lab-coding-plan", plan["model-a"]!, 0, PUBLISHED)).toMatchObject({ price_in: 4, price_out: 20, price_from: "lab/model-a", origin: "upstream" });
    // The conditional rates come with it: base prices first, then the override.
    expect(ext(plan["model-a"]!).pricing.rules!.map((rule) => rule.amount)).toEqual([4, 20, 8]);
    // An entry without an API reference publishes no normalized rates and omits an all-zero plan placeholder.
    expect(ext(plan.listed!).pricing).toMatchObject({ billing: "not_applicable", coverage: "not_applicable", reference_ref: null, rules: null });
    expect(plan.listed!.cost).toEqual({ text: { input: { price: 0.2 }, output: { price: 1.2 } } });
    expect(summarize("lab-coding-plan", plan.listed!, 0, PUBLISHED)).toMatchObject({ price_in: null, price_out: null, price_from: null });
    expect(plan.free!.cost).toBeUndefined();
    expect(ext(plan.free!).pricing).toMatchObject({ billing: "not_applicable", coverage: "not_applicable", rules: null });
    expect(summarize("lab-coding-plan", plan.free!, 0, PUBLISHED)).toMatchObject({ price_in: null, price_out: null, price_from: null });
    // The API entries are billed by their own rates and refer to nothing.
    expect(ext(catalog.lab!.models["model-a"]!).pricing).toMatchObject({ billing: "per_use", reference_ref: null });
    expect(summarize("lab", catalog.lab!.models["model-a-0101"]!, 0, PUBLISHED)).toMatchObject({ price_in: 9, price_from: null });
  });

  it("flags an addition that upstream now has too", () => {
    const { issues } = resolve(
      input([], { additions: [{ id: "lab", name: "Lab", access: "api", access_basis: "b", evidence, models: [] }] }),
    );
    expect(issues[0]).toMatchObject({ level: "warning", code: "addition-collides", target: "lab" });
  });
});

describe("resolve: an entry added to a subscription has a basis", () => {
  // The rule since 2026-11-29: an entry on a subscription exists because the model was evaluated there, or because the
  // vendor's own list names it and the vendor's own page states its price. Listed alone is not enough.
  const page = "https://docs.vendor.ai/models";
  const price = (url = page) => ({
    coverage: "partial" as const, billing: "per_use" as const, reference_ref: null, rule_order: "listed" as const, unparsed: [],
    rules: [
      { id: "input", when: null, meter: "text.input", operation: "set" as const, amount: 8, currency: "USD", unit: { name: "token", quantity: 1000000 }, applies_to: "all_usage" as const, source_path: null },
      { id: "output", when: null, meter: "text.output", operation: "set" as const, amount: 40, currency: "USD", unit: { name: "token", quantity: 1000000 }, applies_to: "all_usage" as const, source_path: null },
    ],
    evidence: [{ kind: "documented" as const, url, date: "2026-11-29", note: "Input $8.00, output $40.00 per 1M tokens." }],
  });
  const listedEvidence: Evidence[] = [{ kind: "listed", url: "https://github.com/ngvoicu/groundtruth/blob/main/listed.json", date: "2026-11-28" }];
  const vendor = (models: AuthoredProvider["models"], accessMethod: "subscription" | "api" = "subscription"): AuthoredProvider => ({
    id: "vendor", name: "Vendor", doc: "https://docs.vendor.ai", access: accessMethod, access_basis: "a login", evidence, models,
  });
  const listed = { vendor: ["priced", "unpriced", "elsewhere"] };

  it("adds a model the vendor lists with the vendor's own price: the price is the entry's, the lab's model is its reference model", () => {
    const { catalog, issues } = resolve(input([], { listed, additions: [vendor([{ id: "priced", inherits: "lab/model-a", pricing: price(), evidence: listedEvidence }])] }));
    const model = catalog.vendor!.models.priced!;
    expect(issues.filter((issue) => issue.target.startsWith("vendor/"))).toEqual([]);
    expect(model).toMatchObject({ name: "Model A", canonical_id: "lab/model-a" });
    expect(ext(model).pricing).toMatchObject({ billing: "per_use", reference_ref: null });
    expect(model.cost).toEqual({ text: { input: { price: 8 }, output: { price: 40 } } });
    expect(ext(model).inherited?.fields).not.toContain("cost");
    expect(summarize("vendor", model, 0, PUBLISHED)).toMatchObject({ price_in: 8, price_out: 40, price_from: null });
    expect(ext(model).safe.price).toMatchObject({ source: "providers.dev", agreement: "single" });
  });

  it("gives no entry to a model the vendor lists without a price on its own page, and fails the build", () => {
    for (const authored of [
      { id: "unpriced", inherits: "lab/model-a", evidence: listedEvidence },
      { id: "elsewhere", inherits: "lab/model-a", pricing: price("https://example.com/someone-elses-prices"), evidence: listedEvidence },
    ]) {
      const { catalog, issues } = resolve(input([], { listed, additions: [vendor([authored])] }));
      expect(catalog.vendor!.models[authored.id]).toBeUndefined();
      expect(issues).toContainEqual(expect.objectContaining({ level: "error", code: "entry-without-basis", target: `vendor/${authored.id}` }));
    }
  });

  it("leaves out a priced model the vendor's list does not name, with a warning", () => {
    for (const lists of [listed, undefined]) {
      const { catalog, issues } = resolve(input([], { ...(lists ? { listed: lists } : {}), additions: [vendor([{ id: "gone", inherits: "lab/model-a", pricing: price(), evidence: listedEvidence }])] }));
      expect(catalog.vendor!.models.gone).toBeUndefined();
      expect(issues).toContainEqual(expect.objectContaining({ level: "warning", code: "entry-not-listed", target: "vendor/gone" }));
    }
  });

  it("adds a model the vendor's own page lists for the plan, opted into on a provider that cites that page: the API list price as a reference, no cache", () => {
    const page: Evidence[] = [{ kind: "listed", url: "https://vendor.ai/plans/models", date: "2026-12-11", note: "The plan's page lists listed-model." }];
    const priced = upstream();
    priced.lab!.models["model-a"]!.cost = { text: { input: { price: 3, cache: { read: 0.15 } }, output: { price: 15 } } };
    priced.lab!.models["model-a"]!.capabilities = { cache: { implicit: { min_tokens: 4096 } } };
    const pageVendor = (models: AuthoredProvider["models"], cites = true): AuthoredProvider => ({ ...vendor(models), evidence: cites ? [...evidence, ...page] : evidence });
    const authored = { id: "listed-model", inherits: "lab/model-a", fields: { capabilities: { reasoning: { supported: true, effort: ["low", "high"] } } }, evidence: page };
    const { catalog, issues } = resolve(input([], { upstream: priced, additions: [pageVendor([authored])] }));
    expect(issues.filter((issue) => issue.target.startsWith("vendor/"))).toEqual([]);
    const model = catalog.vendor!.models["listed-model"]!;
    expect(model).toMatchObject({ name: "Model A", canonical_id: "lab/model-a", capabilities: { reasoning: { effort: ["low", "high"] } } });
    expect(ext(model).pricing).toMatchObject({ billing: "reference", reference_ref: "lab/model-a" });
    expect(summarize("vendor", model, 0, PUBLISHED)).toMatchObject({ price_in: 3, price_out: 15, price_from: "lab/model-a" });
    // Nothing of the API entry's caching: the plan's cache is unknown until it is evaluated there.
    expect((model.capabilities as { cache?: unknown }).cache).toBeUndefined();
    expect(ext(model).cache.documented.modes.implicit.support).toBe("unknown");
    expect(ext(model).safe.cache_short.value).toBeNull();
    // The provider opts in by citing the page itself; a model naming no API entry is judged by the other rules; and
    // Pi's catalog, which is not the vendor's page, is no basis whoever cites it.
    const pi: Evidence[] = [{ kind: "listed", url: "https://pi.dev/api/models", date: "2026-12-11", note: "Pi's catalog lists listed-model for vendor." }];
    const viaPi: AuthoredProvider = { ...vendor([{ ...authored, evidence: pi }]), evidence: [...evidence, ...pi] };
    for (const provider of [pageVendor([authored], false), pageVendor([{ id: "listed-model", evidence: page }]), viaPi]) {
      const refused = resolve(input([], { upstream: priced, additions: [provider] }));
      expect(refused.catalog.vendor!.models["listed-model"]).toBeUndefined();
      expect(refused.issues).toContainEqual(expect.objectContaining({ level: "error", code: "entry-without-basis", target: "vendor/listed-model" }));
    }
  });

  it("keeps an entry evaluated on the subscription without a price, and does not judge an API provider's", () => {
    const evaluated = resolve(input([], { additions: [vendor([{ id: "run", inherits: "lab/model-a", evidence: [{ ...evidence[0]!, kind: "measured" }] }])] }));
    expect(evaluated.catalog.vendor!.models.run).toBeDefined();
    const api = resolve(input([], { additions: [vendor([{ id: "a", inherits: "lab/model-a", evidence }], "api")] }));
    expect(api.catalog.vendor!.models.a).toBeDefined();
    expect(api.issues.filter((issue) => issue.code === "entry-without-basis" || issue.code === "entry-not-listed")).toEqual([]);
  });
});

describe("resolve: the base model of a measured entry, and the lab's price it refers to", () => {
  // A made-up lab whose API entry names its canonical model by a dated id no entry has, and a lab whose every price is 0.
  const labs = (): UpstreamCatalog => ({
    ...upstream(),
    lab: {
      id: "lab",
      name: "Lab",
      models: {
        "lab-flash": { id: "lab-flash", name: "Lab Flash", canonical_id: "lab/lab-v2-flash-1017", cost: { text: { input: { price: 0.15, cache: { read: 0.003 } }, output: { price: 0.6 } } } },
        "lab-v2-flash": { id: "lab-v2-flash", name: "Lab V2 Flash", canonical_id: "lab/lab-v2-flash-1017", cost: { text: { input: { price: 0.15 }, output: { price: 0.6 } } } },
      },
    },
    trial: { id: "trial", name: "Trial", models: { "free-model": { id: "free-model", name: "Free model", canonical_id: "trial/free-model-120b", cost: { text: { input: { price: 0 }, output: { price: 0 } } } } } },
  });
  const run = (id: string, model: string, base: string) => observedRun({ id, route: "lab-login", client: "direct", model, base_model: base, date: "2026-11-06", source: `results/${id}.json`, latest: true });
  const observed: ObservedFile = {
    schema: 1,
    repository: "https://github.com/example/probe",
    routes: { "lab-login": "Lab login" },
    clients: { direct: "plain requests" },
    counting_rules: COUNTING_RULES,
    cache: [run("r1", "flash", "lab/lab-v2-flash-1017"), run("r2", "ghost", "lab/nothing-like-it"), run("r3", "free", "trial/free-model-120b")],
    limits: [],
    known: [],
  };
  const login = { id: "lab-login", name: "Lab login", access: "subscription" as const, access_basis: "a login", evidence, models: [] };
  const labels = { clients: { direct: { id: "direct", label: "Straight to the provider", kind: "direct" as const } }, omit_note_parts_mentioning: [] };
  const resolved = () => resolve(input([], { upstream: labs(), observed, routes: { "lab-login": { provider: "lab-login" } }, labels, additions: [login] }));

  it("takes a measured model's base model from any of its rows, where its first names none", () => {
    // The newest run comes first in the file and names no base model; an older one names it.
    const first = { ...observed, cache: [{ ...observed.cache[0]!, id: "r0", base_model: undefined, date: "2026-11-30" }, ...observed.cache] } as ObservedFile;
    const { catalog } = resolve(input([], { upstream: labs(), observed: first, routes: { "lab-login": { provider: "lab-login" } }, labels, additions: [login] }));
    const flash = catalog["lab-login"]!.models.flash!;
    expect(flash.canonical_id).toBe("lab/lab-v2-flash-1017");
    expect(ext(flash).pricing).toMatchObject({ billing: "reference", reference_ref: "lab/lab-flash" });
    expect(ext(flash).cache.evaluations.map((one) => one.id).sort()).toEqual(["r0", "r1"]);
  });

  it("finds the lab's entry by its canonical id where the base model is no entry, and refers to its price", () => {
    const { catalog } = resolved();
    const flash = catalog["lab-login"]!.models.flash!;
    expect(flash.canonical_id).toBe("lab/lab-v2-flash-1017");
    // Nothing else is taken from the lab's entry: it is not inherited from.
    expect(ext(flash).inherited).toBeNull();
    // No entry has the dated id itself: the first by id serves it.
    expect(ext(flash).pricing).toMatchObject({ billing: "reference", reference_ref: "lab/lab-flash" });
    expect(summarize("lab-login", flash, 0, PUBLISHED)).toMatchObject({ price_in: 0.15, price_out: 0.6, price_from: "lab/lab-flash" });
  });

  it("warns where the base model is neither an entry nor a canonical id, and refers to no price", () => {
    const { catalog, issues } = resolved();
    expect(issues.filter((issue) => issue.code === "base-model-unmatched")).toEqual([
      expect.objectContaining({ level: "warning", target: "lab-login/ghost", message: expect.stringContaining('"lab/nothing-like-it"') }),
    ]);
    const ghost = catalog["lab-login"]!.models.ghost!;
    expect(ghost.canonical_id).toBeUndefined();
    expect(ext(ghost).pricing).toMatchObject({ billing: "not_applicable", reference_ref: null, rules: null });
  });

  it("takes no lab entry whose every price is 0 as a reference: the entry stays not applicable", () => {
    const { catalog } = resolved();
    const free = catalog["lab-login"]!.models.free!;
    expect(free.canonical_id).toBe("trial/free-model-120b");
    expect(ext(free).pricing).toMatchObject({ coverage: "not_applicable", billing: "not_applicable", reference_ref: null, rules: null });
    expect(summarize("lab-login", free, 0, PUBLISHED)).toMatchObject({ price_in: null, price_out: null, price_from: null });
  });

  it("reads a cost as listing a price where any price in it is above 0; conditions and factors are no prices", () => {
    expect(listsPrice({ text: { input: { price: 0 }, output: { price: 0 } } })).toBe(false);
    expect(listsPrice({ text: { input: { price: 0, cache: { read: 0 } }, output: { price: 0 } }, multipliers: [{ when: { utc_hours: { gte: 16 } }, factor: 0.5 }] })).toBe(false);
    expect(listsPrice({ text: { input: { price: 0, overrides: [{ when: { context: { gt: 200000 } }, price: 0 }] }, output: { price: 0 } } })).toBe(false);
    expect(listsPrice({})).toBe(false);
    expect(listsPrice({ text: { input: { price: 0, cache: { read: 0.1 } }, output: { price: 0 } } })).toBe(true);
    expect(listsPrice({ text: { input: { price: 0.15 }, output: { price: 0.6 } } })).toBe(true);
  });
});
