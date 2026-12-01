// The worked examples of the reading rules live in the package providers-dev-reading (packages/reading/examples.json).
// The site publishes that file, byte for byte, at /reading-examples.json, the address the API guide gives.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./files.ts";

export const READING_EXAMPLES = join(ROOT, "packages", "reading", "examples.json");
/** The file's place in a built site. */
export const READING_EXAMPLES_PATH = "reading-examples.json";

/** Writes the package's worked examples into a built site's folder. */
export function publishReadingExamples(dist: string): void {
  copyFileSync(READING_EXAMPLES, join(dist, READING_EXAMPLES_PATH));
}
