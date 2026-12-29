// What `npm run compare:readings -- --against` says changed between two publications (scripts/lib/readings-diff.ts).
import { describe, expect, it } from "vitest";
import { changeLine, changeLines, readingsChanges } from "../scripts/lib/readings-diff.ts";
import type { ProviderReadingsJSON, ReadingJSON } from "../src/core/v3/contract.ts";

const reading = (model: string, fields: object = {}) => ({ model, name: model, ...fields }) as ReadingJSON;
const provider = (id: string, ...readings: ReadingJSON[]): ProviderReadingsJSON => ({ provider: id, readings });
const lines = (old: ProviderReadingsJSON[], now: ProviderReadingsJSON[]) => readingsChanges(old, now).map(changeLine);

describe("the changes between two sets of readings", () => {
  it("none where they are equal, whatever the order of the providers", () => {
    const [a, b] = [provider("a", reading("m")), provider("b", reading("m"))];
    expect(readingsChanges([a, b], structuredClone([b, a]))).toEqual([]);
  });

  it("an added or removed provider, and an added or removed model, are one change each", () => {
    expect(readingsChanges(
      [provider("gone", reading("m"), reading("n")), provider("p", reading("kept"), reading("old"))],
      [provider("fresh", reading("m")), provider("p", reading("kept"), reading("new"))],
    )).toEqual([
      { target: "fresh", field: "provider", old: "absent", new: "present" },
      { target: "gone", field: "provider", old: "present", new: "absent" },
      { target: "p/new", field: "model", old: "absent", new: "present" },
      { target: "p/old", field: "model", old: "present", new: "absent" },
    ]);
  });

  it("a changed field by its path, with the old and the new value", () => {
    const old = reading("m", {
      limits: { input_window: { value: 200000, source: "models.dev", date: "2026-12-01" } },
      effort_levels: ["low", "high"],
      price: { text: [{ when: {}, value: { input: 3, output: 15, cache_write: { "5m": 3.75 } } }] },
    });
    const now = reading("m", {
      limits: { input_window: { value: 1000000, source: "models.dev", date: "2026-12-29" } },
      effort_levels: ["low", "high", "max"],
      price: { text: [{ when: {}, value: { input: 2, output: 15, cache_write: { "5m": null } } }] },
    });
    expect(lines([provider("p", old)], [provider("p", now)])).toEqual([
      "p/m · limits.input_window.value: 200000 -> 1000000",
      'p/m · limits.input_window.date: "2026-12-01" -> "2026-12-29"',
      'p/m · effort_levels: ["low","high"] -> ["low","high","max"]',
      "p/m · price.text[{}].value.input: 3 -> 2",
      "p/m · price.text[{}].value.cache_write.5m: 3.75 -> null",
    ]);
  });

  it("a field or a price card that is only on one side: (none), which is not null; a card is known by its condition, not its place", () => {
    const batch = { when: { batch: true }, value: { input: 1 } };
    const plain = { when: {}, value: { input: 2 } };
    expect(lines(
      [provider("p", reading("m", { effort_default: "high", price: { text: [plain] } }))],
      [provider("p", reading("m", { release_date: "2026-12-29", price: { text: [batch, plain] } }))],
    )).toEqual([
      'p/m · effort_default: "high" -> (none)',
      'p/m · price.text[{"batch":true}]: (none) -> {"when":{"batch":true},"value":{"input":1}}',
      'p/m · release_date: (none) -> "2026-12-29"',
    ]);
  });

  it("rows without a condition, by their place", () => {
    const old = reading("m", { price: { other: [{ meter: "web_search", per: 1000 }] } });
    const now = reading("m", { price: { other: [{ meter: "web_search", per: 1 }, { meter: "storage", per: 1 }] } });
    expect(lines([provider("p", old)], [provider("p", now)])).toEqual([
      "p/m · price.other[0].per: 1000 -> 1",
      'p/m · price.other[1]: (none) -> {"meter":"storage","per":1}',
    ]);
  });

  describe("price cards in another order, as the first that fits counts", () => {
    const [batch, plain] = [{ when: { batch: true }, value: { input: 1 } }, { when: {}, value: { input: 2 } }];
    const changes = (old: object[], now: object[]) => lines([provider("p", reading("m", { price: { text: old } }))], [provider("p", reading("m", { price: { text: now } }))]);
    const order = 'p/m · price.text.order: [{"batch":true},{}] -> [{},{"batch":true}]';

    it("alone", () => {
      expect(changes([batch, plain], [plain, batch])).toEqual([order]);
    });

    it("beside a new price in the same table", () => {
      expect(changes([batch, plain], [plain, { ...batch, value: { input: 0.5 } }])).toEqual(['p/m · price.text[{"batch":true}].value.input: 1 -> 0.5', order]);
    });

    it("but not for a card that only one side has", () => {
      const priority = { when: { service_tier: "priority" }, value: { input: 4 } };
      expect(changes([batch, plain], [priority, batch, plain])).toEqual([`p/m · price.text[{"service_tier":"priority"}]: (none) -> ${JSON.stringify(priority)}`]);
    });
  });

  it("the same models in another order, alone or beside another change", () => {
    expect(lines([provider("p", reading("a"), reading("b"))], [provider("p", reading("b"), reading("a"))])).toEqual(['p · order: ["a","b"] -> ["b","a"]']);
    expect(lines([provider("p", reading("a"), reading("b"))], [provider("p", reading("c"), reading("b"), reading("a"))])).toEqual([
      'p/c · model: "absent" -> "present"',
      'p · order: ["a","b"] -> ["b","a"]',
    ]);
  });

  it("cuts a long value short in its line, not in the change", () => {
    const variants = Array.from({ length: 60 }, (_, at) => `variant-${at}`);
    const [change] = readingsChanges([provider("p", reading("m"))], [provider("p", reading("m", { variants }))]);
    expect(change!.new).toEqual(variants);
    const { length } = JSON.stringify(variants);
    expect(changeLine(change!)).toBe(`p/m · variants: (none) -> ${JSON.stringify(variants).slice(0, 200)}… (${length} characters)`);
  });
});

describe("what is printed of them", () => {
  const dated = (count: number, input: number, date: string) => provider("p", ...Array.from({ length: count }, (_, at) => reading(`m${String(at).padStart(3, "0")}`, { limits: { input_window: { value: input, date } } })));

  it("every changed value, however many, before the first dates, and how many dates are left out", () => {
    const changes = readingsChanges([dated(300, 1, "2026-12-28")], [dated(300, 2, "2026-12-29")]);
    expect(changes).toHaveLength(600);
    const printed = changeLines(changes, 5);
    expect(printed.slice(0, 300)).toEqual(changes.filter(({ field }) => field === "limits.input_window.value").map(changeLine));
    expect(printed.slice(300, 305)).toEqual(changes.filter(({ field }) => field === "limits.input_window.date").slice(0, 5).map(changeLine));
    expect(printed.slice(305)).toEqual(["and 295 more changes of a date"]);
  });

  it("no count where every date is printed", () => {
    expect(changeLines(readingsChanges([dated(2, 1, "2026-12-28")], [dated(2, 1, "2026-12-29")]))).toHaveLength(2);
  });
});
