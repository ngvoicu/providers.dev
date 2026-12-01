// What the tests run: this folder's source, or, with READING_PACKAGE set to an unpacked archive's folder, the archive's
// dist/ and examples.json, as a client installs them (test/packed.ts).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Reading from "../src/index.ts";
import type { Route, Situation, Values } from "../src/index.ts";

export interface Example { id: string; rules: string[]; says: string; route: Route; situation: Situation; values: Values }
export interface ExamplesFile { version: number; reader: string; dataset: Reading.Dataset; examples: Example[] }

const here = dirname(fileURLToPath(import.meta.url));
const packed = process.env.READING_PACKAGE;
const root = packed ?? join(here, "..");

/** The package's exports. */
export const reading = (await import(pathToFileURL(packed ? join(root, "dist", "index.js") : join(root, "src", "index.ts")).href)) as typeof Reading;
/** The worked examples. */
export const file = JSON.parse(readFileSync(join(root, "examples.json"), "utf8")) as ExamplesFile;
/** The package's package.json. */
export const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string; version: string };
/** Which of the two the run tests. */
export const testing = packed ? `the archive unpacked at ${packed}` : "the source";
