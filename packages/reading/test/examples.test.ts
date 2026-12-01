// The worked examples (examples.json): the values a reader must give for each route and request over the dataset in
// the file. This is the package's test suite, and every client's: a client runs the same examples through its own
// path to the values.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { file, manifest, reading, testing } from "./under-test.ts";

const RULES = ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8"];

describe(`the worked examples, on ${testing}`, () => {
  for (const example of file.examples) {
    it(`${example.id}: ${example.says}`, () => {
      assert.deepEqual(reading.read(file.dataset, example.route, example.situation), example.values);
    });
  }

  it("every rule has an example, and every example names the rules it shows", () => {
    for (const rule of RULES) assert.ok(file.examples.some((example) => example.rules.includes(rule)), rule);
    for (const example of file.examples) assert.ok(example.rules.every((rule) => RULES.includes(rule)), example.id);
    assert.equal(new Set(file.examples.map((example) => example.id)).size, file.examples.length);
  });

  it("the reader never changes the answers it reads", () => {
    const before = JSON.stringify(file.dataset);
    for (const example of file.examples) reading.read(file.dataset, example.route, example.situation);
    assert.equal(JSON.stringify(file.dataset), before);
  });

  it("the file names the package version it belongs to", () => {
    assert.equal(manifest.name, "providers-dev-reading");
    assert.equal(file.reader, manifest.version);
  });

  it("the package names the API version it reads", () => {
    assert.match(reading.API, /^\d+\.\d+\.\d+$/);
  });
});
