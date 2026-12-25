import { expect, it } from "vitest";
import { MODEL_ENTRIES } from "../src/core/teamvssolo.ts";
import { get } from "./v3-published.ts";

it("links only entries the catalog has for the models of the round", () => {
  expect(MODEL_ENTRIES.filter((entry) => !get(entry))).toEqual([]);
});
