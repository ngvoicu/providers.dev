// What the published v3 shards hold today: how many prices carry a promotional flag or a condition, how many entries
// have no retention default, and the Pi pair, retention options and plan of named models.
import { expect, it } from "vitest";
import { Meta, PlanningResponse } from "../src/core/v3/contract.ts";
import { derivePiPairs } from "../src/core/v3/projection.ts";
import { match } from "../src/core/v3/rules.ts";
import { expandCache } from "../src/core/v3/select.ts";
import { get, providerReadings, read } from "./v3-published.ts";

const { directory } = Meta.parse(read("v3/meta.json"));
const shards = directory.providers.map(providerReadings);

it("counts the promotional prices, the priced conditions and the explicit null retention defaults", () => {
  const readings = shards.flatMap((shard) => shard.readings);
  expect(readings.filter(({ price }) => price?.promotional)).toHaveLength(7);
  expect(readings.filter(({ price }) => price?.conditions?.length).length).toBeGreaterThanOrEqual(30);
  expect(readings.filter(({ cache }) => cache?.retention?.default === null)).toHaveLength(6);
});

it("pairs the Codex login's Astra with Pi, and asks Kimi's hour through two settings of the Responses API", () => {
  expect(derivePiPairs(shards, directory.pi_routes).get("openai-codex/gpt-6-astra"))
    .toContainEqual({ provider: "openai-codex", sign_in: "login", model: "gpt-6-astra" });
  const options = expandCache(get("moonshotai/kimi-k3.1-pro").cache).retention_options.filter(({ profile }) => profile === "1h");
  expect(options.filter(({ when }) => match(when ?? {}, { api: "responses" }) === true).map(({ settings }) => settings.map(({ path }) => path)))
    .toEqual([["/prompt_cache_options/mode", "/prompt_cache_options/ttl"]]);
});

it("plans Astra's window and cache from its documentation, with no Pi field", () => {
  const planning = PlanningResponse.parse(read("v3/planning.json"));
  const plan = planning.data.providers.find(({ provider }) => provider === "openai")?.entries.find(({ model }) => model === "gpt-6.2-astra");
  expect(plan?.window).toEqual({ documented: 922000, status: "not_contradicted" });
  expect(plan?.cache).toEqual({ documented: 1800, status: "not_contradicted" });
});
