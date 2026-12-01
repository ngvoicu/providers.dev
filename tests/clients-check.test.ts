// The consistency check's own parts (scripts/check-clients.ts, scripts/lib/clients-check/): the ports it refuses,
// what counts as a difference, the routes and cases it works out from the data, the Provimux column. The check itself
// needs the other repositories and a gateway, and is run by hand; it is not part of `npm run check` nor of Publish.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { differenceOf } from "../scripts/lib/clients-check/compare.ts";
import { assertPortAllowed, freePort, REFUSED_PORTS, scratchConfig, type Figures } from "../scripts/lib/clients-check/gateway.ts";
import { provimuxValues } from "../scripts/lib/clients-check/provimux-column.ts";
import { routesOf, unreachedSubscriptions } from "../scripts/lib/clients-check/routes.ts";
import type { Dataset, GatewayAccount } from "../src/core/reading.ts";
import { ROOT } from "./helpers.ts";

const examples = JSON.parse(readFileSync(join(ROOT, "public", "reading-examples.json"), "utf8")) as { dataset: Dataset };

describe("the scratch gateway", () => {
  it("never uses 8317 or 8787", async () => {
    expect([...REFUSED_PORTS].sort()).toEqual([8317, 8787]);
    for (const port of [8317, 8787]) {
      expect(() => assertPortAllowed(port)).toThrow(/refused/);
      expect(() => scratchConfig({ port, folder: "/tmp/x", managementKey: "m", clientKey: "c" })).toThrow(/refused/);
    }
    const port = await freePort();
    expect(REFUSED_PORTS.has(port)).toBe(false);
  });

  it("is configured with no account, a key made for the run, the figures on, on 127.0.0.1", () => {
    const config = scratchConfig({ port: 41234, folder: "/tmp/check", managementKey: "made-for-the-run", clientKey: "client" });
    expect(config).toContain('host: "127.0.0.1"');
    expect(config).toContain("port: 41234");
    expect(config).toContain('secret-key: "made-for-the-run"');
    expect(config).toContain("published-lists: true");
    expect(config).toContain('auth-dir: "/tmp/check/auths"');
    expect(config).not.toMatch(/api-keys:\n\s+(claude|codex|gemini):/);
  });
});

describe("what counts as a difference", () => {
  it("guessed, missing, differs, and agreement", () => {
    expect(differenceOf(null, 4)).toBe("guessed");
    expect(differenceOf(4, null)).toBe("missing");
    expect(differenceOf(4, 5)).toBe("differs");
    expect(differenceOf(4, 4)).toBeUndefined();
    expect(differenceOf(null, null)).toBeUndefined();
    expect(differenceOf(["high", "low"], ["low", "high"])).toBeUndefined();
    expect(differenceOf("api", "subscription")).toBe("differs");
  });

  it("a client's 0 is unknown or 0, never a value it guessed", () => {
    expect(differenceOf(null, 0, true)).toBeUndefined();
    expect(differenceOf(0, 0, true)).toBeUndefined();
    expect(differenceOf(2, 0, true)).toBe("missing");
    expect(differenceOf(null, 0)).toBe("guessed");
  });
});

describe("the routes and their cases, from the data", () => {
  const piModels = { acme: { "acme-large": {}, "acme-unlisted": {} } };
  const routes = routesOf(examples.dataset, piModels);
  const byId = new Map(routes.map((one) => [one.id, one]));

  it("Pi's routes with a key and with a login, and a Pi model no entry is for", () => {
    expect(byId.get("acme/acme-large (key)")?.group).toBe("pi_key");
    expect(byId.get("acme/mini (key)")?.route).toEqual({ kind: "pi_key", pi_provider: "acme", pi_model: "mini" });
    expect(byId.get("acme/acme-large (login)")?.group).toBe("pi_login");
    expect(byId.get("acme/acme-unlisted (key, no entry)")?.group).toBe("no_entry");
  });

  it("each case the entry's data distinguishes, varied alone", () => {
    const labels = byId.get("acme/acme-large (key)")!.cases.map((one) => one.label);
    expect(labels).toEqual(["base", "input > 200000", "lifetime 5m", "lifetime 1h", "at 2027-02-01T00:00:00Z"]);
    expect(byId.get("acme/acme-fast (key)")!.cases.map((one) => one.label)).toEqual(["base", "input > 100000", "tier priority"]);
  });

  it("says which subscription entries no route reaches", () => {
    // acme-plan is no provider Provimux names, and Pi's login reaches both of its entries.
    expect(unreachedSubscriptions(examples.dataset, routes)).toEqual([]);
    expect(unreachedSubscriptions(examples.dataset, routes.filter((one) => one.group !== "pi_login"))).toEqual(["acme-plan/acme-large", "acme-plan/acme-old", "acme-plan/acme-pro"]);
  });

  it("--only keeps the routes of a provider or a ref", () => {
    const only = routesOf(examples.dataset, piModels, "acme-plan");
    expect(only.map((one) => one.id).sort()).toEqual(["acme/acme-large (login)", "acme/acme-old (login)", "acme/acme-pro (login)"]);
  });
});

describe("the Provimux column, contract 1", () => {
  const figures: Figures = {
    contract: 1, state: "held", dataset_version: "example000000001", generated_at: null,
    entries: {
      "acme/acme-large": {
        access: "api",
        price: { billing: "per_use", reference: null, input: 2, output: 10, cache_read: 0.2, cache_write: [{ lifetime_s: 300, price: 2.5 }, { lifetime_s: 3600, price: 4 }], tiers: [{ input_tokens_above: 200000, input: 4, output: 15, cache_read: null, cache_write: null }] },
        cache: { short: { rely_on_s: 240 }, long: { rely_on_s: 3600 } },
        input_window: { tokens: 400000, at_least: false },
        max_output: { tokens: 64000, at_least: false },
      },
    },
  };
  const account: GatewayAccount = { access: "key", answered: ["acme/acme-large"], expected: null, adds: {} };
  const route = { kind: "provimux" as const, model: "acme-large", accounts: [account] };
  const base = { input_tokens: 0, lifetime: null, service_tier: null, at: "2027-01-10T06:00:00.000Z" };

  it("each key against its field, the lifetime of the profile asked", () => {
    expect(provimuxValues(examples.dataset, figures, route, base)).toEqual({
      values: { access: "api", billing: "per_use", price_from: null, window: 400000, max_output: 64000, lifetime_s: 240, "price.input": 2, "price.output": 10, "price.cache_read": 0.2, "price.cache_write": 2.5 },
      notReached: [],
    });
    const long = provimuxValues(examples.dataset, figures, route, { ...base, lifetime: "1h", input_tokens: 250000 });
    expect(long !== "not held" && long.values).toMatchObject({ lifetime_s: 3600, "price.input": 4, "price.cache_read": 0.2, "price.cache_write": 4 });
  });

  it("no price where a request names a service tier, and not held where the gateway has no figures", () => {
    const tier = provimuxValues(examples.dataset, figures, route, { ...base, service_tier: "priority" });
    expect(tier !== "not held" && Object.keys(tier.values)).not.toContain("price.input");
    expect(provimuxValues(examples.dataset, figures, { ...route, accounts: [{ ...account, answered: ["acme/acme-small"] }] }, base)).toBe("not held");
  });
});

describe("where the check runs", () => {
  it("by hand only: not in npm run check, not in Publish", () => {
    const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
    expect(scripts["check:clients"]).toBe("node scripts/check-clients.ts");
    for (const name of ["check", "test", "build"]) expect(scripts[name]).not.toContain("check-clients");
    for (const workflow of ["publish.yml", "check.yml"]) expect(readFileSync(join(ROOT, ".github", "workflows", workflow), "utf8")).not.toContain("check:clients");
  });
});
