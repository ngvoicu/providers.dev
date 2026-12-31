// The calculator's search and links on named models of the published dataset.
import { expect, it } from "vitest";
import { pricesCacheStrategy } from "../src/core/calculator-page.ts";
import { ask, search } from "./calculator-search.ts";
import { meta, providerReadings } from "./v3-published.ts";

/** The provider's entries whose page links to the calculator. */
const linked = (provider: string): string[] =>
  providerReadings(provider).readings.filter((r) => !r.listing_only && pricesCacheStrategy(provider, r, meta.generated_at)).map((r) => `${provider}/${r.model}`);

it("finds openai gpt-6.2-sol first, past every reseller of the model", async () => {
  // The case that could not be chosen: the words match every reseller of the model, and the first page of the
  // API's own order, the one page the script asked for before, ends before the provider named.
  const words = await ask("/api/v3/entries?q=openai%20gpt-6.2-sol&limit=20");
  expect(words.total).toBeGreaterThan(20);
  expect(words.data.map((row) => `${row.provider}/${row.model}`)).not.toContain("openai/gpt-6.2-sol");
  const found = await search("openai gpt-6.2-sol");
  expect(found.ids[0]).toBe("openai/gpt-6.2-sol");
  expect(found.total).toBe(words.total);
});

it("links Anthropic's, OpenAI's and Moonshot's cached models, and finds OpenAI's and Moonshot's by provider and by words", async () => {
  expect(linked("anthropic")).toContain("anthropic/claude-opus-5-5");
  const openai = linked("openai"), moonshot = linked("moonshotai");
  expect(openai).toEqual(expect.arrayContaining(["openai/gpt-6.2-astra", "openai/gpt-6.2-sol"]));
  expect(openai.length).toBeGreaterThanOrEqual(7);
  expect(moonshot.length).toBeGreaterThanOrEqual(2);
  for (const provider of ["openai", "moonshotai"]) {
    const entries = providerReadings(provider).readings.filter((r) => !r.listing_only);
    const count = Math.min(5, entries.length);
    const first = (await search(provider)).ids.slice(0, count);
    expect(new Set(first).size).toBe(count);
    expect(first.every((found) => found.startsWith(`${provider}/`))).toBe(true);
  }
  for (const id of [...openai, ...moonshot]) {
    expect((await search(id.replace("/", " "))).ids[0]).toBe(id);
  }
});
