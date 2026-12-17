import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as yaml } from "yaml";
import { z } from "zod";
import { evaluateResponse } from "../src/core/calc.ts";
import { DEFAULT_WORKLOAD, parseEntryId } from "../src/core/calc-url.ts";
import { buildListings } from "../src/core/listings.ts";
import type { PiList, PiModel } from "../src/core/pi.ts";
import { parseDocsYaml, ProviderDocsFile } from "../src/core/provider-docs.ts";
import { resolve } from "../src/core/resolve.ts";
import {
  AccessRules,
  AuthoredListing,
  AuthoredProvider,
  ObservedFile,
  OverrideFile,
  RouteMap,
  type UpstreamCatalog,
} from "../src/core/schema.ts";
import { EntrySummary, One, ProviderReadings, Snapshot } from "../src/core/v3/contract.ts";
import { ROOT } from "./helpers.ts";

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("Meta Model API Contributor removal and Muse Code subscription preservation", () => {
  const upstream: UpstreamCatalog = {
    meta: JSON.parse(read("data/upstream/providers/meta.json")),
  };
  const access = AccessRules.parse(yaml(read("data/authored/access.yaml")));
  const additions = [AuthoredProvider.parse(yaml(read("data/authored/providers/meta-subscription.yaml")))];
  const overrides = ["meta", "meta-subscription"].map((id) => OverrideFile.parse(yaml(read(`data/authored/overrides/${id}.yaml`))));
  const providerDocs = [ProviderDocsFile.parse(parseDocsYaml(read("data/authored/provider-docs/meta.yaml")))];
  const observed = ObservedFile.parse(JSON.parse(read("data/sources/observed.json")));
  const routes = RouteMap.parse(yaml(read("data/authored/routes.yaml")));
  const piMeta = JSON.parse(read("data/pi/providers/meta.json")) as { id: string; models: Record<string, PiModel> };
  const authoredListings = [AuthoredListing.parse(yaml(read("data/authored/listings/meta-subscription.yaml")))];

  const makeContributorModel = (id: "muse-spark-1.2-contributor" | "muse-spark-1.3-contributor") => {
    const baseId = id.replace(/-contributor$/, "");
    const base = structuredClone(upstream.meta!.models[baseId]!);
    return { ...base, id, name: `${base.name} Contributor`, status: "deprecated" };
  };

  const resolveMeta = (metaUpstream: UpstreamCatalog) =>
    resolve({
      upstream: metaUpstream,
      additions,
      overrides,
      access,
      observed,
      routes,
      providerDocs,
      upstreamDate: "2026-12-17",
    });

  const metaPiList: PiList = {
    provider: "meta",
    pi_provider: "meta",
    models: [
      ...Object.values(piMeta.models),
      ...(["muse-spark-1.2-contributor", "muse-spark-1.3-contributor"] as const)
        .filter((id) => !Object.hasOwn(piMeta.models, id))
        .map((id) => ({
          id,
          name: `${id} (pi fixture)`,
          contextWindow: 1048576,
          maxTokens: 131072,
          input: ["text"],
          reasoning: true,
        })),
    ].map((model) => ({
      id: model.id,
      pi_model: model.id,
      name: model.name,
      context_window: model.contextWindow,
      max_output: model.maxTokens,
      input: [...model.input],
      reasoning: model.reasoning,
    })),
  };

  const EXPECTED_META_MODELS = [
    "muse-ember-1.0",
    "muse-ember-1.1",
    "muse-image-1.0",
    "muse-image-2.0",
    "muse-spark-1.1",
    "muse-spark-1.2",
    "muse-spark-1.3",
    "muse-video-2.0",
    "muse-wonder-1.0",
  ];

  it("excludes Muse Spark Contributor variants from meta both while upstream+pi list them and after upstream drops them while pi still lists them", () => {
    const withUpstreamContributors: UpstreamCatalog = {
      meta: {
        ...structuredClone(upstream.meta!),
        models: {
          ...structuredClone(upstream.meta!.models),
          "muse-spark-1.2-contributor": makeContributorModel("muse-spark-1.2-contributor"),
          "muse-spark-1.3-contributor": makeContributorModel("muse-spark-1.3-contributor"),
        },
      },
    };
    const withoutUpstreamContributors: UpstreamCatalog = {
      meta: {
        ...structuredClone(upstream.meta!),
        models: Object.fromEntries(
          Object.entries(structuredClone(upstream.meta!.models)).filter(
            ([id]) => id !== "muse-spark-1.2-contributor" && id !== "muse-spark-1.3-contributor",
          ),
        ),
      },
    };

    expect(metaPiList.models.map((m) => m.id)).toEqual(
      expect.arrayContaining(["muse-spark-1.2-contributor", "muse-spark-1.3-contributor"]),
    );

    for (const [label, fixtureUpstream, expectedRemovedCount] of [
      ["upstream+pi", withUpstreamContributors, 1],
      ["pi-only (upstream already removed)", withoutUpstreamContributors, 0],
    ] as const) {
      const resolved = resolveMeta(fixtureUpstream);

      expect(Object.keys(resolved.catalog.meta!.models).sort(), label).toEqual(EXPECTED_META_MODELS);
      expect(
        resolved.issues.filter((issue) => issue.code === "orphan-override" && issue.target.startsWith("meta/muse-spark-")),
        label,
      ).toEqual([]);

      const metaExclusions = resolved.exclusions.filter((item) => item.kind === "entry" && item.target.startsWith("meta/"));
      const excludedTargets = metaExclusions.map((item) => item.target).sort();
      expect(excludedTargets, label).toEqual(["meta/muse-spark-1.2-contributor", "meta/muse-spark-1.3-contributor"]);
      for (const item of metaExclusions) {
        expect(item.entries, `${label}:${item.target}`).toBe(expectedRemovedCount);
        expect(item.evidence.map((e) => e.url), `${label}:${item.target}`).toContain("https://dev.meta.ai/docs/pricing-rate-limits");
      }

      const metaDocIssues = resolved.issues.filter(
        (issue) => issue.target.startsWith("meta/") && (issue.code === "provider-docs-unrecorded" || issue.code === "provider-docs-unrecorded-orphan"),
      );
      expect(metaDocIssues, label).toEqual([]);

      const { listings, issues: listingIssues } = buildListings({
        catalog: resolved.catalog,
        excluded: excludedTargets,
        listed: {
          providers: {
            meta: {
              date: "2026-12-17",
              client: "provimux",
              models: [{ id: "muse-spark-1.3" }, { id: "muse-spark-1.3-contributor" }],
            },
          },
        },
        authored: authoredListings,
        upstreamDate: "2026-12-17",
        pi: { date: "2026-12-17", lists: [metaPiList] },
      });
      const metaListing = listings.find((l) => l.provider === "meta")!;
      expect(metaListing.models!.map((m) => m.id), label).not.toContain("muse-spark-1.2-contributor");
      expect(metaListing.models!.map((m) => m.id), label).not.toContain("muse-spark-1.3-contributor");
      expect(listingIssues.filter((issue) => issue.code === "listing-excluded-listed").map((issue) => issue.target), label).toEqual([
        "listings/meta/muse-spark-1.3-contributor",
      ]);

      const subListing = listings.find((l) => l.provider === "meta-subscription")!;
      expect(subListing.models!.map((m) => m.id), label).toEqual(
        expect.arrayContaining(["muse-spark-1.3", "muse-spark-1.3-contributor", "muse-spark-1.2", "muse-spark-1.2-contributor"]),
      );
    }

    // Live upstream snapshot also resolves cleanly with zero unrecorded or orphan-override issues for Meta.
    const liveResolved = resolveMeta(upstream);
    expect(Object.keys(liveResolved.catalog.meta!.models).sort()).toEqual(EXPECTED_META_MODELS);
    expect(
      liveResolved.issues.filter(
        (issue) => issue.target.startsWith("meta/") && (issue.code === "provider-docs-unrecorded" || issue.code === "provider-docs-unrecorded-orphan" || issue.code === "orphan-override"),
      ),
    ).toEqual([]);
  });

  it("publishes clean Standard API readings, intact Muse Code subscriptions, and excludes Contributor from meta v3 readings, entries and calculator", () => {
    const metaShard = One(ProviderReadings).parse(JSON.parse(read("data/published/v3/readings/meta.json")));
    const subShard = One(ProviderReadings).parse(JSON.parse(read("data/published/v3/readings/meta-subscription.json")));

    const metaModels = metaShard.data.readings.map((r) => r.model).sort();
    expect(metaModels).not.toContain("muse-spark-1.2-contributor");
    expect(metaModels).not.toContain("muse-spark-1.3-contributor");
    expect(metaModels).toEqual(EXPECTED_META_MODELS);

    // v3 lists every entry in index.json: meta's are its readings, with no Contributor variant.
    const index = z.strictObject({ meta: Snapshot, entries: z.array(EntrySummary) }).parse(JSON.parse(read("data/published/v3/index.json")));
    const metaIndexModels = index.entries.filter((e) => e.provider === "meta").map((e) => e.model).sort();
    expect(metaIndexModels).not.toContain("muse-spark-1.2-contributor");
    expect(metaIndexModels).not.toContain("muse-spark-1.3-contributor");
    expect(metaIndexModels).toEqual(metaModels);

    const spark13 = metaShard.data.readings.find((r) => r.model === "muse-spark-1.3")!;
    expect(spark13.access).toBe("api");
    expect(spark13.price?.billing).toEqual([{ when: {}, value: "per_use" }]);
    expect(spark13.price?.text).toEqual([{ when: {}, value: { input: 1.25, output: 4.25, cache_read: 0.15 } }]);

    const ember11 = metaShard.data.readings.find((r) => r.model === "muse-ember-1.1")!;
    expect(ember11.access).toBe("api");
    expect(ember11.price?.billing).toEqual([{ when: {}, value: "per_use" }]);
    expect(ember11.price?.text).toEqual([{ when: {}, value: { input: 0.07, output: 0.35, cache_read: 0.002 } }]);
    expect(ember11.price?.conditions).toBeUndefined();

    // Calculator still prices valid Standard API models without stale promo caveats.
    const emberCalc = evaluateResponse(
      metaShard,
      { workload: DEFAULT_WORKLOAD, chosen: {}, basis: "measured", through: null, at: metaShard.meta.generated_at },
      parseEntryId("meta/muse-ember-1.1")!,
    );
    expect(emberCalc.strategies.find((s) => s.id === "none")?.total).toBe("0.0749");
    expect(emberCalc.caveats.map((c) => c.code)).not.toContain("price_conditions");

    // Muse Code subscription entries keep access="subscription", billing="included", and valid API references.
    for (const [id, ref] of [
      ["muse-ember-1.0", "meta/muse-ember-1.0"],
      ["muse-spark-1.3", "meta/muse-spark-1.3"],
      ["muse-wonder-1.0", "meta/muse-wonder-1.0"],
    ] as const) {
      const row = subShard.data.readings.find((r) => r.model === id)!;
      expect(row.access, id).toBe("subscription");
      expect(row.listing_only, id).toBeUndefined();
      expect(row.price?.billing, id).toEqual([{ when: {}, value: "included" }]);
      expect(row.price?.reference, id).toMatchObject({ status: "known", ref });
    }
    for (const id of ["muse-spark-1.2-contributor", "muse-spark-1.3-contributor"]) {
      const row = subShard.data.readings.find((r) => r.model === id)!;
      expect(row.listing_only, id).toBe(true);
      expect(row.access, id).toBeUndefined();
      expect(row.price, id).toBeUndefined();
    }
  });
});
