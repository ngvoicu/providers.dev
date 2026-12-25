import { defineConfig } from "vitest/config";

/**
 * Two buckets, told apart by the file's name alone, so a new test is always in exactly one of them:
 *
 * - `invariants`: true of any data an import can bring, or of the code alone. Every run of Publish stops on a failure.
 * - `pinned` (`*.pinned.test.ts`): what a named model, page or count is today. An import may change it without anything
 *   being wrong, so a scheduled Publish of the live site's code only warns (scripts/pinned-gate.ts); a push, a pull
 *   request and `npm run check` stop.
 */
const PINNED = "tests/**/*.pinned.test.ts";

export default defineConfig({
  test: {
    testTimeout: 30000,
    setupFiles: ["tests/setup.ts"],
    projects: [
      { extends: true, test: { name: "invariants", include: ["tests/**/*.test.ts"], exclude: [PINNED] } },
      { extends: true, test: { name: "pinned", include: [PINNED] } },
    ],
  },
});
