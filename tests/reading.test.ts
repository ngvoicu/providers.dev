// The site's side of the reading rules. The reference reader and its worked examples are the package
// providers-dev-reading (packages/reading/), whose own tests run every example (`npm run test:reading`). Here: the
// examples are cut from this API's contract, the API guide states the rules and points to the package and the
// examples, the package reads this API, and the build publishes the package's examples at /reading-examples.json.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { publishReadingExamples, READING_EXAMPLES, READING_EXAMPLES_PATH } from "../scripts/lib/reading-examples.ts";
import { EntrySummarySchema, ListingModelSchema, PiProviderSchema } from "../src/core/contract.ts";
import { API_VERSION, openapi } from "../src/core/openapi.ts";
import { API, type Dataset } from "../packages/reading/src/index.ts";
import { ROOT } from "./helpers.ts";

const file = JSON.parse(readFileSync(READING_EXAMPLES, "utf8")) as { reader: string; dataset: Dataset };
const manifest = JSON.parse(readFileSync(join(ROOT, "packages", "reading", "package.json"), "utf8")) as { name: string; version: string };
const RULES = ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8"];
const guide = openapi()["x-guide"] as Array<{ id: string; title: string; paragraphs: string[] }>;
const text = (id: string) => guide.find((one) => one.id === id)!.paragraphs.join("\n");

describe("the package and the site", () => {
  it("the examples' answers are cut from the contract's shapes: no key the API does not publish", () => {
    const summaryKeys = new Set(Object.keys(EntrySummarySchema.shape));
    for (const summary of file.dataset.summaries as Array<Record<string, unknown>>) {
      for (const key of Object.keys(summary)) expect(summaryKeys.has(key), `summary key ${key}`).toBe(true);
    }
    const rowKeys = new Set(Object.keys(ListingModelSchema.shape));
    for (const listing of file.dataset.listings as Array<{ models: Array<Record<string, unknown>> }>) {
      for (const row of listing.models) for (const key of Object.keys(row)) expect(rowKeys.has(key), `listing key ${key}`).toBe(true);
    }
    const piKeys = new Set(Object.keys(PiProviderSchema.shape));
    for (const one of file.dataset.pi_providers as Array<Record<string, unknown>>) {
      for (const key of Object.keys(one)) expect(piKeys.has(key), `pi-providers key ${key}`).toBe(true);
    }
  });

  it("the package reads this API version or an earlier one, and its README says which", () => {
    const parts = (version: string) => version.split(".").map(Number);
    const [major, minor, patch] = parts(API);
    const [siteMajor, siteMinor, sitePatch] = parts(API_VERSION);
    expect(major).toBe(siteMajor);
    expect(minor! * 1e6 + patch!).toBeLessThanOrEqual(siteMinor! * 1e6 + sitePatch!);
    const readme = readFileSync(join(ROOT, "packages", "reading", "README.md"), "utf8");
    expect(readme).toContain(`| ${manifest.version} | ${API} |`);
    expect(readme).toContain("https://providers.dev/docs/api/#reading");
  });

  it("the examples name the package version, and the changelog has it", () => {
    expect(manifest.name).toBe("providers-dev-reading");
    expect(file.reader).toBe(manifest.version);
    expect(readFileSync(join(ROOT, "packages", "reading", "CHANGELOG.md"), "utf8")).toContain(`## [${manifest.version}] - `);
  });

  it("the build publishes the package's examples at /reading-examples.json, byte for byte, and public/ holds no copy", () => {
    const dist = mkdtempSync(join(tmpdir(), "providers-dev-reading-examples-"));
    try {
      publishReadingExamples(dist);
      expect(READING_EXAMPLES_PATH).toBe("reading-examples.json");
      expect(readFileSync(join(dist, READING_EXAMPLES_PATH))).toEqual(readFileSync(READING_EXAMPLES));
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
    expect(existsSync(join(ROOT, "public", "reading-examples.json"))).toBe(false);
  });
});

describe("the rules in the API guide", () => {
  const section = guide.find((one) => one.id === "reading");

  it("has the section, every rule once, the package and the file of worked examples", () => {
    expect(section?.title).toBe("Reading the data as a client");
    const text = section!.paragraphs.join("\n");
    for (const rule of RULES) expect(text.match(new RegExp(`\\b${rule}\\.`, "g"))?.length, rule).toBe(1);
    expect(text).toContain("https://providers.dev/reading-examples.json");
    expect(text).toContain("the npm package providers-dev-reading");
  });

  it("R5 and R8 say what an unknown adds does in the words the reader and the clients use", () => {
    const reader = readFileSync(join(ROOT, "packages", "reading", "src", "read.ts"), "utf8");
    const words = [
      "Where the gateway states that what it adds is unknown (`adds` null), the value the request carries is unknown: no lifetime and no write price, whatever the client sent.",
      "When two accounts name the same entry, an unknown write price ranks as the dearest (never priced at the known one).",
    ];
    for (const sentence of words) {
      expect(text("reading")).toContain(sentence);
      expect(reader).toContain(sentence);
    }
  });

  it("Pi's providers point to R8 for a way in with several providers", () => {
    const schemas = (openapi().components as { schemas: Record<string, { properties: Record<string, { description?: string }> }> }).schemas;
    const description = String(schemas.PiProviderAccess?.properties.providers?.description);
    expect(description).toContain("R8");
    expect(description).not.toContain("the smaller value");
  });

  it("R4: the guide says what applies before list_from, cache and tiers included", () => {
    expect(text("reading")).toContain("before that day the introductory price applies: introductory.price_in and price_out for input and output, and no other part is known");
    expect(text("pricing-rules")).toContain("introductory states the text input and output price only: before list_from, a request's cache-read and cache-write prices are unknown");
  });

  it("R5: the guide sends a client that cannot tell a split from a missing one to the next source", () => {
    const r5 = guide.find((one) => one.id === "reading")!.paragraphs.find((one) => one.startsWith("R5."))!;
    expect(r5).toContain("A client that cannot tell a reported split of the cache writes by lifetime from a missing one");
    expect(r5).toContain("takes the next source");
  });
});

describe("the package's publish workflow", () => {
  type Job = { if?: string; environment?: string; permissions: Record<string, string>; steps: Array<{ name?: string; run?: string; uses?: string }> };
  const workflow = parse(readFileSync(join(ROOT, ".github", "workflows", "publish-reading.yml"), "utf8")) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    jobs: Record<string, Job>;
  };

  it("starts on a tag reading-v<version> pushed to GitHub, and nothing else", () => {
    expect(workflow.on).toEqual({ push: { tags: ["reading-v*"] } });
    for (const job of Object.values(workflow.jobs)) expect(job.if).toContain("github.server_url == 'https://github.com'");
  });

  it("checks that the tag's version is the package's, the examples', the README's and the changelog's", () => {
    const plan = workflow.jobs.test!.steps.find((step) => step.name === "The tag, the version and the package")!.run!;
    expect(plan).toContain("^refs/tags/reading-v([0-9]+\\.[0-9]+\\.[0-9]+)$");
    expect(plan).toContain('[ "$named" = "$version" ]');
    expect(plan).toContain("jq -r .reader examples.json");
    expect(plan).toContain("CHANGELOG.md");
    expect(plan).toContain("README.md");
  });

  it("only the publish job holds the OIDC token, in the environment npm, and publishes the tested archive with provenance", () => {
    expect(workflow.permissions).toEqual({});
    expect(workflow.jobs.test!.permissions).toEqual({ contents: "read" });
    expect(workflow.jobs.publish!.permissions["id-token"]).toBe("write");
    expect(workflow.jobs.publish!.environment).toBe("npm");
    const publish = workflow.jobs.publish!.steps.map((step) => step.run ?? "").join("\n");
    expect(publish).toContain("npm publish --provenance --ignore-scripts --access public");
    expect(publish).toContain('= "$INTEGRITY" ]');
    expect(workflow.jobs.publish!.steps.some((step) => step.uses?.startsWith("actions/checkout"))).toBe(false);
  });
});
